import mqtt, { MqttClient } from 'mqtt';
import { io, Socket } from 'socket.io-client';
import type { DeviceInfo, DevicePlatform } from '../types';

export interface SignalingHandlers {
  onConnect: (selfId: string) => void;
  onDisconnect: () => void;
  onDevicesList: (devices: DeviceInfo[]) => void;
  onIncomingRequest: (payload: { fromId: string; fromName: string }) => void;
  onCancelled: (payload: { fromId: string }) => void;
  onDeclined: (payload: { peerId: string; peerName: string }) => void;
  onAccepted: (payload: { peerId: string; peerName: string }) => void;
  onError: (payload: { message: string }) => void;
  onOffer: (payload: { fromId: string; sdp: RTCSessionDescriptionInit }) => void;
  onAnswer: (payload: { fromId: string; sdp: RTCSessionDescriptionInit }) => void;
  onIceCandidate: (payload: { fromId: string; candidate: RTCIceCandidateInit }) => void;
  onEnded: (payload: { byId: string }) => void;
}

export interface SignalingClient {
  register: (name: string, platform: DevicePlatform) => void;
  rename: (name: string) => void;
  refreshDevices: () => void;
  setBusy: (busy: boolean) => void;
  sendMirrorRequest: (targetId: string) => void;
  cancelMirrorRequest: (targetId: string) => void;
  acceptMirrorRequest: (targetId: string) => void;
  declineMirrorRequest: (targetId: string) => void;
  sendOffer: (targetId: string, sdp: RTCSessionDescriptionInit) => void;
  sendAnswer: (targetId: string, sdp: RTCSessionDescriptionInit) => void;
  sendIceCandidate: (targetId: string, candidate: RTCIceCandidateInit) => void;
  stopMirror: (targetId: string) => void;
  disconnect: () => void;
}

interface PresencePayload {
  id: string;
  name: string;
  platform: DevicePlatform;
  busy: boolean;
  ts: number;
}

function getAppScopeHash(): string {
  const raw = `${window.location.origin}${window.location.pathname.replace(/\/+$/, '')}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

async function hasBackendSignaling(explicitUrl?: string): Promise<boolean> {
  if (explicitUrl) return true;
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1600);
    const res = await fetch('./api/health', { signal: controller.signal, cache: 'no-store' });
    window.clearTimeout(timer);
    if (!res.ok) return false;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return false;
    const data = (await res.json()) as { ok?: boolean };
    return Boolean(data?.ok);
  } catch {
    return false;
  }
}

function createSocketIoSignaling(
  url: string | undefined,
  initialName: string,
  platform: DevicePlatform,
  handlers: SignalingHandlers
): SignalingClient {
  let currentName = initialName;

  const socket: Socket = io(url, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1200,
  });

  socket.on('connect', () => {
    handlers.onConnect(socket.id ?? '');
    socket.emit('device:register', { name: currentName, platform });
  });

  socket.on('disconnect', () => handlers.onDisconnect());
  socket.on('devices:list', (list: DeviceInfo[]) => handlers.onDevicesList(list));
  socket.on('mirror:incoming', (p) => handlers.onIncomingRequest(p));
  socket.on('mirror:cancelled', (p) => handlers.onCancelled(p));
  socket.on('mirror:declined', (p) => handlers.onDeclined(p));
  socket.on('mirror:accepted', (p) => handlers.onAccepted(p));
  socket.on('mirror:error', (p) => handlers.onError(p));
  socket.on('webrtc:offer', (p) => handlers.onOffer(p));
  socket.on('webrtc:answer', (p) => handlers.onAnswer(p));
  socket.on('webrtc:ice-candidate', (p) => handlers.onIceCandidate(p));
  socket.on('mirror:ended', (p) => handlers.onEnded(p));

  return {
    register: (name, plat) => {
      currentName = name;
      socket.emit('device:register', { name, platform: plat });
    },
    rename: (name) => {
      currentName = name;
      socket.emit('device:rename', { name });
    },
    refreshDevices: () => {
      if (socket.connected) {
        socket.emit('devices:refresh');
      } else {
        socket.connect();
      }
    },
    setBusy: () => {
      // Managed server-side in Socket.io mode
    },
    sendMirrorRequest: (targetId) => socket.emit('mirror:request', { targetId }),
    cancelMirrorRequest: (targetId) => socket.emit('mirror:cancel', { targetId }),
    acceptMirrorRequest: (targetId) => socket.emit('mirror:accept', { targetId }),
    declineMirrorRequest: (targetId) => socket.emit('mirror:decline', { targetId }),
    sendOffer: (targetId, sdp) => socket.emit('webrtc:offer', { targetId, sdp }),
    sendAnswer: (targetId, sdp) => socket.emit('webrtc:answer', { targetId, sdp }),
    sendIceCandidate: (targetId, candidate) =>
      socket.emit('webrtc:ice-candidate', { targetId, candidate }),
    stopMirror: (targetId) => socket.emit('mirror:stop', { targetId }),
    disconnect: () => {
      socket.disconnect();
    },
  };
}

const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

function createMqttSignaling(
  initialName: string,
  initialPlatform: DevicePlatform,
  handlers: SignalingHandlers
): SignalingClient {
  const clientId = `smhk-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
  const scope = getAppScopeHash();
  const baseTopic = `screen-mirror-hk/v1/${scope}`;
  const presenceTopicPrefix = `${baseTopic}/presence/`;
  const selfPresenceTopic = `${presenceTopicPrefix}${clientId}`;
  const discoverTopic = `${baseTopic}/discover`;
  const selfSignalTopic = `${baseTopic}/signal/${clientId}`;

  let currentName = initialName;
  let currentPlatform = initialPlatform;
  let currentBusy = false;
  let disposed = false;
  let brokerIdx = 0;
  let client: MqttClient | null = null;
  let heartbeatTimer: number | null = null;
  let pruneTimer: number | null = null;

  const peers = new Map<string, PresencePayload>();

  const emitDevices = () => {
    const now = Date.now();
    let changed = false;
    for (const [id, rec] of peers.entries()) {
      if (now - rec.ts > 40000) {
        peers.delete(id);
        changed = true;
      }
    }
    const list: DeviceInfo[] = Array.from(peers.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ id, name, platform, busy }) => ({ id, name, platform, busy }));
    handlers.onDevicesList(list);
    if (changed) {
      // stale devices pruned silently
    }
  };

  const publishPresence = () => {
    if (!client?.connected) return;
    const payload: PresencePayload = {
      id: clientId,
      name: currentName,
      platform: currentPlatform,
      busy: currentBusy,
      ts: Date.now(),
    };
    client.publish(selfPresenceTopic, JSON.stringify(payload), { qos: 0, retain: true });
  };

  const publishSignal = (targetId: string, type: string, data: Record<string, unknown> = {}) => {
    if (!client?.connected || !targetId) return;
    client.publish(
      `${baseTopic}/signal/${targetId}`,
      JSON.stringify({
        type,
        fromId: clientId,
        fromName: currentName,
        ...data,
      }),
      { qos: 1, retain: false }
    );
  };

  const connectBroker = (idx: number) => {
    if (disposed) return;
    const brokerUrl = MQTT_BROKERS[idx % MQTT_BROKERS.length];

    const c = mqtt.connect(brokerUrl, {
      clientId,
      clean: true,
      keepalive: 25,
      reconnectPeriod: 3000,
      connectTimeout: 8000,
      will: {
        topic: selfPresenceTopic,
        payload: '',
        qos: 0,
        retain: true,
      },
    });
    client = c;

    let connectedOnce = false;

    c.on('connect', () => {
      connectedOnce = true;
      handlers.onConnect(clientId);
      c.subscribe([`${presenceTopicPrefix}+`, discoverTopic, selfSignalTopic], { qos: 1 }, () => {
        publishPresence();
        c.publish(discoverTopic, JSON.stringify({ fromId: clientId, ts: Date.now() }), {
          qos: 0,
          retain: false,
        });
      });
    });

    c.on('error', () => {
      if (!connectedOnce && !disposed) {
        c.end(true);
        brokerIdx += 1;
        if (brokerIdx < MQTT_BROKERS.length * 2) {
          connectBroker(brokerIdx);
        }
      }
    });

    c.on('offline', () => handlers.onDisconnect());
    c.on('close', () => {
      if (!disposed) handlers.onDisconnect();
    });

    c.on('message', (topic, messageBuffer) => {
      const raw = messageBuffer.toString();

      if (topic.startsWith(presenceTopicPrefix)) {
        const peerId = topic.slice(presenceTopicPrefix.length);
        if (!peerId || peerId === clientId) return;

        if (!raw) {
          peers.delete(peerId);
          emitDevices();
          return;
        }

        try {
          const parsed = JSON.parse(raw) as PresencePayload;
          if (!parsed?.id || Date.now() - parsed.ts > 40000) {
            // Clear stale retained device
            peers.delete(peerId);
            if (Date.now() - (parsed?.ts ?? 0) > 60000) {
              c.publish(topic, '', { qos: 0, retain: true });
            }
          } else {
            peers.set(peerId, parsed);
          }
          emitDevices();
        } catch {
          // ignore malformed payload
        }
        return;
      }

      if (topic === discoverTopic) {
        try {
          const parsed = JSON.parse(raw) as { fromId?: string };
          if (parsed?.fromId && parsed.fromId !== clientId) {
            publishPresence();
          }
        } catch {
          publishPresence();
        }
        return;
      }

      if (topic === selfSignalTopic) {
        try {
          const msg = JSON.parse(raw) as {
            type: string;
            fromId: string;
            fromName: string;
            sdp?: RTCSessionDescriptionInit;
            candidate?: RTCIceCandidateInit;
          };
          if (!msg?.fromId || msg.fromId === clientId) return;

          switch (msg.type) {
            case 'mirror:request':
              handlers.onIncomingRequest({ fromId: msg.fromId, fromName: msg.fromName });
              break;
            case 'mirror:cancel':
              handlers.onCancelled({ fromId: msg.fromId });
              break;
            case 'mirror:accept':
              handlers.onAccepted({ peerId: msg.fromId, peerName: msg.fromName });
              break;
            case 'mirror:decline':
              handlers.onDeclined({ peerId: msg.fromId, peerName: msg.fromName });
              break;
            case 'mirror:stop':
              handlers.onEnded({ byId: msg.fromId });
              break;
            case 'webrtc:offer':
              if (msg.sdp) handlers.onOffer({ fromId: msg.fromId, sdp: msg.sdp });
              break;
            case 'webrtc:answer':
              if (msg.sdp) handlers.onAnswer({ fromId: msg.fromId, sdp: msg.sdp });
              break;
            case 'webrtc:ice-candidate':
              if (msg.candidate) {
                handlers.onIceCandidate({ fromId: msg.fromId, candidate: msg.candidate });
              }
              break;
          }
        } catch {
          // ignore invalid signal message
        }
      }
    });
  };

  connectBroker(0);

  heartbeatTimer = window.setInterval(() => {
    publishPresence();
  }, 14000);

  pruneTimer = window.setInterval(() => {
    emitDevices();
  }, 15000);

  const handlePageHide = () => {
    if (client?.connected) {
      client.publish(selfPresenceTopic, '', { qos: 0, retain: true });
    }
  };
  window.addEventListener('pagehide', handlePageHide);
  window.addEventListener('beforeunload', handlePageHide);

  return {
    register: (name, platform) => {
      currentName = name;
      currentPlatform = platform;
      publishPresence();
    },
    rename: (name) => {
      currentName = name;
      publishPresence();
    },
    refreshDevices: () => {
      if (client?.connected) {
        publishPresence();
        client.publish(discoverTopic, JSON.stringify({ fromId: clientId, ts: Date.now() }), {
          qos: 0,
          retain: false,
        });
        emitDevices();
      } else {
        client?.reconnect();
      }
    },
    setBusy: (busy) => {
      currentBusy = busy;
      publishPresence();
    },
    sendMirrorRequest: (targetId) => {
      if (!peers.has(targetId)) {
        handlers.onError({ message: 'Selected device is no longer available.' });
        return;
      }
      publishSignal(targetId, 'mirror:request');
    },
    cancelMirrorRequest: (targetId) => publishSignal(targetId, 'mirror:cancel'),
    acceptMirrorRequest: (targetId) => {
      currentBusy = true;
      publishPresence();
      publishSignal(targetId, 'mirror:accept');
    },
    declineMirrorRequest: (targetId) => publishSignal(targetId, 'mirror:decline'),
    sendOffer: (targetId, sdp) => publishSignal(targetId, 'webrtc:offer', { sdp }),
    sendAnswer: (targetId, sdp) => publishSignal(targetId, 'webrtc:answer', { sdp }),
    sendIceCandidate: (targetId, candidate) =>
      publishSignal(targetId, 'webrtc:ice-candidate', { candidate }),
    stopMirror: (targetId) => {
      currentBusy = false;
      publishPresence();
      if (targetId) publishSignal(targetId, 'mirror:stop');
    },
    disconnect: () => {
      disposed = true;
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);
      if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
      if (pruneTimer !== null) window.clearInterval(pruneTimer);
      if (client?.connected) {
        client.publish(selfPresenceTopic, '', { qos: 0, retain: true });
      }
      client?.end(true);
      client = null;
    },
  };
}

export async function createSignalingClient(
  initialName: string,
  platform: DevicePlatform,
  handlers: SignalingHandlers
): Promise<SignalingClient> {
  const queryServer =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('server') || undefined
      : undefined;
  const envServer =
    (import.meta as unknown as { env?: { VITE_SIGNALING_URL?: string } }).env
      ?.VITE_SIGNALING_URL || undefined;
  const explicitUrl = queryServer || envServer;

  const useSocketIo = await hasBackendSignaling(explicitUrl);
  if (useSocketIo) {
    return createSocketIoSignaling(explicitUrl, initialName, platform, handlers);
  }
  return createMqttSignaling(initialName, platform, handlers);
}
