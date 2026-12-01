import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';
import { createServer as createViteServer } from 'vite';

interface DeviceRecord {
  id: string;
  name: string;
  platform: 'iOS' | 'Android' | 'Desktop';
  busy: boolean;
  connectedAt: number;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);

  const io = new Server(httpServer, {
    destroyUpgrade: false,
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
  });

  // Purely in-memory device registry & session signaling state (zero DB)
  const devices = new Map<string, DeviceRecord>();
  const activePairs = new Map<string, string>(); // socketId -> peerSocketId
  const pendingRequests = new Map<string, string>(); // targetId -> senderId

  const sanitizeName = (raw: unknown, fallbackId: string): string => {
    if (typeof raw !== 'string') {
      return `Mobile-${fallbackId.slice(0, 4).toUpperCase()}`;
    }
    const trimmed = raw.trim().replace(/\s+/g, ' ').slice(0, 28);
    return trimmed || `Mobile-${fallbackId.slice(0, 4).toUpperCase()}`;
  };

  const sanitizePlatform = (raw: unknown): 'iOS' | 'Android' | 'Desktop' => {
    if (raw === 'iOS' || raw === 'Android' || raw === 'Desktop') {
      return raw;
    }
    return 'Desktop';
  };

  const broadcastDevices = () => {
    const list = Array.from(devices.values())
      .sort((a, b) => a.connectedAt - b.connectedAt)
      .map(({ id, name, platform, busy }) => ({ id, name, platform, busy }));
    io.emit('devices:list', list);
  };

  const clearPairFor = (socketId: string, notifyPeer: boolean) => {
    const peerId = activePairs.get(socketId);
    if (peerId) {
      activePairs.delete(socketId);
      activePairs.delete(peerId);

      const selfDevice = devices.get(socketId);
      if (selfDevice) selfDevice.busy = false;

      const peerDevice = devices.get(peerId);
      if (peerDevice) peerDevice.busy = false;

      if (notifyPeer) {
        io.to(peerId).emit('mirror:ended', { byId: socketId });
      }
    }

    // Clear any pending request initiated by or targeting this socket
    const pendingSender = pendingRequests.get(socketId);
    if (pendingSender) {
      pendingRequests.delete(socketId);
      if (notifyPeer) {
        io.to(pendingSender).emit('mirror:declined', {
          peerId: socketId,
          peerName: devices.get(socketId)?.name ?? 'Device',
        });
      }
    }

    for (const [targetId, senderId] of pendingRequests.entries()) {
      if (senderId === socketId) {
        pendingRequests.delete(targetId);
        if (notifyPeer) {
          io.to(targetId).emit('mirror:cancelled', { fromId: socketId });
        }
      }
    }
  };

  io.on('connection', (socket) => {
    socket.on('device:register', (payload?: { name?: string; platform?: string }) => {
      const existing = devices.get(socket.id);
      const record: DeviceRecord = {
        id: socket.id,
        name: sanitizeName(payload?.name, socket.id),
        platform: sanitizePlatform(payload?.platform),
        busy: existing?.busy ?? false,
        connectedAt: existing?.connectedAt ?? Date.now(),
      };
      devices.set(socket.id, record);
      broadcastDevices();
    });

    socket.on('device:rename', (payload?: { name?: string }) => {
      const existing = devices.get(socket.id);
      if (!existing) return;
      existing.name = sanitizeName(payload?.name, socket.id);
      broadcastDevices();
    });

    socket.on('devices:refresh', () => {
      const list = Array.from(devices.values())
        .sort((a, b) => a.connectedAt - b.connectedAt)
        .map(({ id, name, platform, busy }) => ({ id, name, platform, busy }));
      socket.emit('devices:list', list);
    });

    socket.on('mirror:request', (payload?: { targetId?: string }) => {
      const targetId = payload?.targetId;
      if (!targetId || targetId === socket.id) return;

      const sender = devices.get(socket.id);
      const target = devices.get(targetId);

      if (!sender || !target) {
        socket.emit('mirror:error', { message: 'Selected device is no longer available.' });
        return;
      }

      if (target.busy || activePairs.has(targetId) || pendingRequests.has(targetId)) {
        socket.emit('mirror:error', { message: `${target.name} is currently busy with another session.` });
        return;
      }

      pendingRequests.set(targetId, socket.id);
      io.to(targetId).emit('mirror:incoming', {
        fromId: socket.id,
        fromName: sender.name,
      });
    });

    socket.on('mirror:cancel', (payload?: { targetId?: string }) => {
      const targetId = payload?.targetId;
      if (!targetId) return;
      if (pendingRequests.get(targetId) === socket.id) {
        pendingRequests.delete(targetId);
        io.to(targetId).emit('mirror:cancelled', { fromId: socket.id });
      }
    });

    socket.on('mirror:accept', (payload?: { targetId?: string }) => {
      const senderId = payload?.targetId;
      if (!senderId) return;

      if (pendingRequests.get(socket.id) !== senderId) {
        socket.emit('mirror:error', { message: 'Connection request expired or was cancelled.' });
        return;
      }

      pendingRequests.delete(socket.id);

      const receiver = devices.get(socket.id);
      const sender = devices.get(senderId);
      if (!receiver || !sender) {
        socket.emit('mirror:error', { message: 'Sender disconnected before session started.' });
        return;
      }

      receiver.busy = true;
      sender.busy = true;
      activePairs.set(socket.id, senderId);
      activePairs.set(senderId, socket.id);
      broadcastDevices();

      io.to(senderId).emit('mirror:accepted', {
        peerId: socket.id,
        peerName: receiver.name,
      });
    });

    socket.on('mirror:decline', (payload?: { targetId?: string }) => {
      const senderId = payload?.targetId;
      if (!senderId) return;

      if (pendingRequests.get(socket.id) === senderId) {
        pendingRequests.delete(socket.id);
      }

      const receiver = devices.get(socket.id);
      io.to(senderId).emit('mirror:declined', {
        peerId: socket.id,
        peerName: receiver?.name ?? 'Device',
      });
    });

    socket.on('webrtc:offer', (payload?: { targetId?: string; sdp?: unknown }) => {
      if (!payload?.targetId || !payload?.sdp) return;
      if (activePairs.get(socket.id) !== payload.targetId) return;
      io.to(payload.targetId).emit('webrtc:offer', {
        fromId: socket.id,
        sdp: payload.sdp,
      });
    });

    socket.on('webrtc:answer', (payload?: { targetId?: string; sdp?: unknown }) => {
      if (!payload?.targetId || !payload?.sdp) return;
      if (activePairs.get(socket.id) !== payload.targetId) return;
      io.to(payload.targetId).emit('webrtc:answer', {
        fromId: socket.id,
        sdp: payload.sdp,
      });
    });

    socket.on('webrtc:ice-candidate', (payload?: { targetId?: string; candidate?: unknown }) => {
      if (!payload?.targetId || !payload?.candidate) return;
      if (activePairs.get(socket.id) !== payload.targetId) return;
      io.to(payload.targetId).emit('webrtc:ice-candidate', {
        fromId: socket.id,
        candidate: payload.candidate,
      });
    });

    socket.on('mirror:ice-restart', (payload?: { targetId?: string }) => {
      if (!payload?.targetId) return;
      if (activePairs.get(socket.id) !== payload.targetId) return;
      io.to(payload.targetId).emit('mirror:ice-restart', {
        fromId: socket.id,
      });
    });

    socket.on('mirror:stop', (payload?: { targetId?: string }) => {
      const targetId = payload?.targetId || activePairs.get(socket.id);
      clearPairFor(socket.id, true);
      if (targetId && activePairs.get(targetId) === socket.id) {
        clearPairFor(targetId, false);
      }
      broadcastDevices();
    });

    socket.on('disconnect', () => {
      clearPairFor(socket.id, true);
      devices.delete(socket.id);
      broadcastDevices();
    });
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, connectedDevices: devices.size });
  });

  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: {
          server: httpServer,
          path: '/__vite_hmr',
        },
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Screen Mirror by HK server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
