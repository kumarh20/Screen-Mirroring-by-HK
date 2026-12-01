const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface MqttWillOptions {
  topic: string;
  payload: string;
  qos: 0 | 1;
  retain: boolean;
}

export interface MqttConnectOptions {
  clientId: string;
  keepalive?: number;
  connectTimeoutMs?: number;
  will?: MqttWillOptions;
}

export interface MqttPublishOptions {
  qos?: 0 | 1;
  retain?: boolean;
}

type MqttEventMap = {
  connect: () => void;
  error: (err: Error) => void;
  close: () => void;
  message: (topic: string, payload: string) => void;
};

function encodeRemainingLength(len: number): number[] {
  const bytes: number[] = [];
  let n = len;
  do {
    let digit = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) digit |= 0x80;
    bytes.push(digit);
  } while (n > 0);
  return bytes;
}

function decodeRemainingLength(
  buf: Uint8Array,
  offset: number
): { length: number; headerBytes: number } | null {
  let multiplier = 1;
  let value = 0;
  let pos = offset;
  let count = 0;

  while (true) {
    if (pos >= buf.length) return null;
    const encoded = buf[pos++];
    value += (encoded & 0x7f) * multiplier;
    count += 1;
    if ((encoded & 0x80) === 0) {
      return { length: value, headerBytes: count };
    }
    if (count >= 4) {
      throw new Error('Malformed MQTT remaining length');
    }
    multiplier *= 128;
  }
}

function encodeUtf8String(str: string): Uint8Array {
  const utf8 = textEncoder.encode(str);
  const out = new Uint8Array(2 + utf8.length);
  out[0] = (utf8.length >> 8) & 0xff;
  out[1] = utf8.length & 0xff;
  out.set(utf8, 2);
  return out;
}

function buildPacket(firstByte: number, chunks: Uint8Array[]): Uint8Array {
  let bodyLen = 0;
  for (const c of chunks) bodyLen += c.length;
  const remLen = encodeRemainingLength(bodyLen);
  const packet = new Uint8Array(1 + remLen.length + bodyLen);
  packet[0] = firstByte;
  packet.set(remLen, 1);
  let offset = 1 + remLen.length;
  for (const c of chunks) {
    packet.set(c, offset);
    offset += c.length;
  }
  return packet;
}

function concatUint8Arrays(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export class BrowserMqttClient {
  private ws: WebSocket | null = null;
  private nextPacketId = 1;
  private rxBuffer: Uint8Array = new Uint8Array(0);
  private pingTimer: number | null = null;
  private connectTimer: number | null = null;
  private subCallbacks = new Map<number, () => void>();
  private listeners: { [K in keyof MqttEventMap]: Set<MqttEventMap[K]> } = {
    connect: new Set(),
    error: new Set(),
    close: new Set(),
    message: new Set(),
  };

  public connected = false;
  private closedByUser = false;
  private awaitingPingResp = false;

  constructor(
    private readonly url: string,
    private readonly options: MqttConnectOptions
  ) {
    this.openSocket();
  }

  public on<K extends keyof MqttEventMap>(event: K, fn: MqttEventMap[K]): void {
    (this.listeners[event] as Set<MqttEventMap[K]>).add(fn);
  }

  private emit<K extends keyof MqttEventMap>(
    event: K,
    ...args: Parameters<MqttEventMap[K]>
  ): void {
    for (const fn of this.listeners[event]) {
      try {
        (fn as (...a: Parameters<MqttEventMap[K]>) => void)(...args);
      } catch {
        // isolate listener errors
      }
    }
  }

  private allocPacketId(): number {
    const id = this.nextPacketId;
    this.nextPacketId = this.nextPacketId >= 0xffff ? 1 : this.nextPacketId + 1;
    return id;
  }

  private openSocket(): void {
    const timeoutMs = this.options.connectTimeoutMs ?? 7000;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url, 'mqtt');
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      this.emit('error', err instanceof Error ? err : new Error(String(err)));
      return;
    }

    this.ws = ws;

    this.connectTimer = window.setTimeout(() => {
      if (!this.connected && !this.closedByUser) {
        this.emit('error', new Error('MQTT connection timeout'));
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    }, timeoutMs);

    ws.onopen = () => {
      if (this.closedByUser) return;
      this.sendConnectPacket();
    };

    ws.onmessage = (evt) => {
      if (this.closedByUser) return;
      let incoming: Uint8Array;
      if (evt.data instanceof ArrayBuffer) {
        incoming = new Uint8Array(evt.data);
      } else if (evt.data instanceof Uint8Array) {
        incoming = evt.data;
      } else {
        return;
      }
      this.rxBuffer = concatUint8Arrays(this.rxBuffer, incoming);
      this.drainRxBuffer();
    };

    ws.onerror = () => {
      if (!this.closedByUser) {
        this.emit('error', new Error('MQTT WebSocket error'));
      }
    };

    ws.onclose = () => {
      this.clearTimers();
      this.connected = false;
      this.subCallbacks.clear();
      if (!this.closedByUser) {
        this.emit('close');
      }
    };
  }

  private clearTimers(): void {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private sendRaw(bytes: Uint8Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  }

  private sendConnectPacket(): void {
    const keepalive = this.options.keepalive ?? 25;
    const will = this.options.will;

    let flags = 0x02; // Clean session
    if (will) {
      flags |= 0x04 | ((will.qos & 0x03) << 3) | (will.retain ? 0x20 : 0x00);
    }

    const varHeader = new Uint8Array([
      0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, // "MQTT"
      0x04, // MQTT 3.1.1
      flags,
      (keepalive >> 8) & 0xff,
      keepalive & 0xff,
    ]);

    const chunks: Uint8Array[] = [varHeader, encodeUtf8String(this.options.clientId)];
    if (will) {
      chunks.push(encodeUtf8String(will.topic), encodeUtf8String(will.payload));
    }

    this.sendRaw(buildPacket(0x10, chunks));
  }

  private drainRxBuffer(): void {
    while (this.rxBuffer.length >= 2) {
      const firstByte = this.rxBuffer[0];
      let decoded: { length: number; headerBytes: number } | null;
      try {
        decoded = decodeRemainingLength(this.rxBuffer, 1);
      } catch (err) {
        this.emit('error', err instanceof Error ? err : new Error(String(err)));
        this.end(true);
        return;
      }

      if (!decoded) return; // wait for more bytes

      const totalPacketLen = 1 + decoded.headerBytes + decoded.length;
      if (this.rxBuffer.length < totalPacketLen) return; // incomplete packet

      const bodyStart = 1 + decoded.headerBytes;
      const body = this.rxBuffer.subarray(bodyStart, totalPacketLen);
      this.rxBuffer = this.rxBuffer.subarray(totalPacketLen);

      this.handlePacket(firstByte, body);
    }
  }

  private handlePacket(firstByte: number, body: Uint8Array): void {
    const packetType = (firstByte >> 4) & 0x0f;

    if (packetType === 2) {
      // CONNACK
      if (this.connectTimer !== null) {
        window.clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }
      const returnCode = body.length >= 2 ? body[1] : 255;
      if (returnCode === 0) {
        this.connected = true;
        this.awaitingPingResp = false;
        const keepalive = this.options.keepalive ?? 25;
        const intervalMs = Math.max(5000, Math.floor(keepalive * 700));
        this.pingTimer = window.setInterval(() => {
          if (this.awaitingPingResp) {
            this.emit('error', new Error('MQTT ping timeout'));
            this.end(true);
            return;
          }
          this.awaitingPingResp = true;
          this.sendRaw(new Uint8Array([0xc0, 0x00]));
        }, intervalMs);
        this.emit('connect');
      } else {
        this.emit('error', new Error(`MQTT CONNACK rejected (${returnCode})`));
        this.end(true);
      }
      return;
    }

    if (packetType === 3) {
      // PUBLISH
      const qos = (firstByte >> 1) & 0x03;
      if (body.length < 2) return;
      const topicLen = (body[0] << 8) | body[1];
      let pos = 2 + topicLen;
      if (pos > body.length) return;
      const topic = textDecoder.decode(body.subarray(2, pos));

      if (qos > 0) {
        if (pos + 2 > body.length) return;
        const packetId = (body[pos] << 8) | body[pos + 1];
        pos += 2;
        if (qos === 1) {
          this.sendRaw(new Uint8Array([0x40, 0x02, (packetId >> 8) & 0xff, packetId & 0xff]));
        }
      }

      const payload = textDecoder.decode(body.subarray(pos));
      this.emit('message', topic, payload);
      return;
    }

    if (packetType === 13) {
      // PINGRESP
      this.awaitingPingResp = false;
      return;
    }

    if (packetType === 9 && body.length >= 2) {
      // SUBACK
      const packetId = (body[0] << 8) | body[1];
      const cb = this.subCallbacks.get(packetId);
      if (cb) {
        this.subCallbacks.delete(packetId);
        cb();
      }
    }
  }

  public subscribe(topics: string[], qos: 0 | 1 = 1, onSubAck?: () => void): void {
    if (!this.connected || topics.length === 0) return;
    const packetId = this.allocPacketId();
    const chunks: Uint8Array[] = [new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff])];
    for (const topic of topics) {
      chunks.push(encodeUtf8String(topic), new Uint8Array([qos]));
    }
    if (onSubAck) {
      this.subCallbacks.set(packetId, onSubAck);
    }
    this.sendRaw(buildPacket(0x82, chunks));
  }

  public publish(topic: string, payload: string, opts: MqttPublishOptions = {}): void {
    if (!this.connected) return;
    const qos = opts.qos ?? 0;
    const retain = opts.retain ? 1 : 0;
    const firstByte = 0x30 | (qos << 1) | retain;

    const chunks: Uint8Array[] = [encodeUtf8String(topic)];
    if (qos > 0) {
      const packetId = this.allocPacketId();
      chunks.push(new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]));
    }
    const payloadBytes = textEncoder.encode(payload);
    if (payloadBytes.length > 0) {
      chunks.push(payloadBytes);
    }

    this.sendRaw(buildPacket(firstByte, chunks));
  }

  public end(force = false): void {
    this.closedByUser = true;
    this.clearTimers();
    this.subCallbacks.clear();

    if (this.ws) {
      if (!force && this.connected && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.sendRaw(new Uint8Array([0xe0, 0x00])); // DISCONNECT
        } catch {
          // ignore
        }
      }
      this.connected = false;
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
