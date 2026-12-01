import { Capacitor } from '@capacitor/core';
import { io, Socket } from 'socket.io-client';
import type { DeviceInfo, DevicePlatform } from '../types';
import { BrowserMqttClient } from './mqttWebSocket';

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
  onIceRestartRequest: (payload: { fromId: string }) => void;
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
  requestIceRestart: (targetId: string) => void;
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
  const customScope =
    (import.meta as unknown as { env?: { VITE_MIRROR_SCOPE?: string } }).env
      ?.VITE_MIRROR_SCOPE || '';
  return customScope.trim() || 'hk-screen-mirror-v1';
}

async function hasBackendSignaling(explicitUrl?: string): Promise<boolean> {
  if (explicitUrl) return true;
  if (Capacitor.isNativePlatform()) return false;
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
  socket.on('mirror:ice-restart', (p) => handlers.onIceRestartRequest(p));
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
    requestIceRestart: (targetId) => socket.emit('mirror:ice-restart', { targetId }),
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

interface TrackedPeer extends PresencePayload {
  receivedAt: number;
}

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
  let client: BrowserMqttClient | null = null;
  let heartbeatTimer: number | null = null;
  let pruneTimer: number | null = null;
  let reconnectTimer: number | null = null;

  const peers = new Map<string, TrackedPeer>();

  const emitDevices = () => {
    const now = Date.now();
    for (const [id, rec] of peers.entries()) {
      if (now - rec.receivedAt > 45000) {
        peers.delete(id);
      }
    }
    const list: DeviceInfo[] = Array.from(peers.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ id, name, platform, busy }) => ({ id, name, platform, busy }));
    handlers.onDevicesList(list);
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

  const scheduleReconnect = (delayMs: number, advanceBroker: boolean) => {
    if (disposed || reconnectTimer !== null) return;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      if (disposed) return;
      if (advanceBroker) brokerIdx += 1;
      connectBroker(brokerIdx);
    }, delayMs);
  };

  const connectBroker = (idx: number) => {
    if (disposed) return;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (client) {
      client.end(true);
      client = null;
    }

    const brokerUrl = MQTT_BROKERS[idx % MQTT_BROKERS.length];
    const c = new BrowserMqttClient(brokerUrl, {
      clientId,
      keepalive: 25,
      connectTimeoutMs: 6500,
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
      if (disposed || client !== c) return;
      connectedOnce = true;
      handlers.onConnect(clientId);
      c.subscribe([`${presenceTopicPrefix}+`, discoverTopic, selfSignalTopic], 1, () => {
        if (disposed || client !== c) return;
        publishPresence();
        c.publish(discoverTopic, JSON.stringify({ fromId: clientId, ts: Date.now() }), {
          qos: 0,
          retain: false,
        });
      });
    });

    c.on('error', () => {
      if (disposed || client !== c) return;
      c.end(true);
      client = null;
      if (!connectedOnce) {
        scheduleReconnect(250, true);
      } else {
        handlers.onDisconnect();
        scheduleReconnect(2500, false);
      }
    });

    c.on('close', () => {
      if (disposed || client !== c) return;
      client = null;
      handlers.onDisconnect();
      scheduleReconnect(connectedOnce ? 2500 : 400, !connectedOnce);
    });

    c.on('message', (topic, raw) => {
      if (disposed || client !== c) return;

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
          if (!parsed?.id) return;
          // Prune truly ancient orphaned retained presence (> 24 hours) without rejecting normal clock skew
          if (typeof parsed.ts === 'number' && Math.abs(Date.now() - parsed.ts) > 86_400_000) {
            peers.delete(peerId);
            c.publish(topic, '', { qos: 0, retain: true });
          } else {
            peers.set(peerId, {
              ...parsed,
              receivedAt: Date.now(),
            });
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
            case 'mirror:ice-restart':
              handlers.onIceRestartRequest({ fromId: msg.fromId });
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
  const ensureConnectedOnResume = () => {
    if (disposed) return;
    if (document.visibilityState === 'visible' && !client?.connected) {
      connectBroker(brokerIdx);
    }
  };
  const handleOnline = () => {
    if (disposed) return;
    if (!client?.connected) {
      connectBroker(brokerIdx);
    }
  };
  window.addEventListener('pagehide', handlePageHide);
  window.addEventListener('beforeunload', handlePageHide);
  window.addEventListener('online', handleOnline);
  document.addEventListener('visibilitychange', ensureConnectedOnResume);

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
        connectBroker(brokerIdx);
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
    requestIceRestart: (targetId) => publishSignal(targetId, 'mirror:ice-restart'),
    stopMirror: (targetId) => {
      currentBusy = false;
      publishPresence();
      if (targetId) publishSignal(targetId, 'mirror:stop');
    },
    disconnect: () => {
      disposed = true;
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', ensureConnectedOnResume);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
      if (pruneTimer !== null) window.clearInterval(pruneTimer);
      if (client?.connected) {
        client.publish(selfPresenceTopic, '', { qos: 0, retain: true });
      }
      client?.end(false);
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
