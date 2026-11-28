import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import type {
  ActivePeer,
  DeviceInfo,
  DevicePlatform,
  IncomingRequest,
  MirrorSessionState,
} from '../types';

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

function detectPlatform(): DevicePlatform {
  if (typeof navigator === 'undefined') return 'Desktop';
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/.test(ua)) return 'iOS';
  if (/Android/i.test(ua)) return 'Android';
  return 'Desktop';
}

function getInitialDeviceName(): string {
  try {
    const saved = sessionStorage.getItem('sm_device_name');
    if (saved && saved.trim()) return saved.trim();
  } catch {
    // sessionStorage unavailable
  }
  const suffix = Math.floor(1000 + Math.random() * 9000);
  const generated = `Mobile-${suffix}`;
  try {
    sessionStorage.setItem('sm_device_name', generated);
  } catch {
    // ignore
  }
  return generated;
}

export function useScreenMirror() {
  const [deviceName, setDeviceName] = useState<string>(() => getInitialDeviceName());
  const [mySocketId, setMySocketId] = useState<string | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);

  const [sessionState, setSessionState] = useState<MirrorSessionState>('idle');
  const [activePeer, setActivePeer] = useState<ActivePeer | null>(null);
  const [incomingRequest, setIncomingRequest] = useState<IncomingRequest | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);

  const platform = useMemo(() => detectPlatform(), []);

  const captureSupported = useMemo(() => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    return (
      window.isSecureContext &&
      Boolean(navigator.mediaDevices) &&
      typeof navigator.mediaDevices.getDisplayMedia === 'function'
    );
  }, []);

  const socketRef = useRef<Socket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const activePeerRef = useRef<ActivePeer | null>(null);
  const sessionStateRef = useRef<MirrorSessionState>('idle');
  const deviceNameRef = useRef<string>(deviceName);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);

  useEffect(() => {
    deviceNameRef.current = deviceName;
  }, [deviceName]);

  useEffect(() => {
    sessionStateRef.current = sessionState;
  }, [sessionState]);

  useEffect(() => {
    activePeerRef.current = activePeer;
  }, [activePeer]);

  const cleanupWebRTC = useCallback(() => {
    pendingIceRef.current = [];

    if (pcRef.current) {
      pcRef.current.onicecandidate = null;
      pcRef.current.ontrack = null;
      pcRef.current.oniceconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      localStreamRef.current = null;
    }

    setLocalStream(null);
    setRemoteStream(null);
  }, []);

  const resetToIdle = useCallback(
    (note?: string) => {
      cleanupWebRTC();
      setActivePeer(null);
      setIncomingRequest(null);
      setSessionState('idle');
      if (note) {
        setStatusNote(note);
      }
    },
    [cleanupWebRTC]
  );

  const stopMirroring = useCallback(() => {
    const peer = activePeerRef.current;
    const currentState = sessionStateRef.current;

    if (currentState === 'waiting' && peer) {
      socketRef.current?.emit('mirror:cancel', { targetId: peer.id });
    } else if (peer) {
      socketRef.current?.emit('mirror:stop', { targetId: peer.id });
    }

    resetToIdle();
  }, [resetToIdle]);

  const createPeerConnection = useCallback(
    (peerId: string) => {
      if (pcRef.current) {
        pcRef.current.close();
      }

      const pc = new RTCPeerConnection(ICE_SERVERS);
      pcRef.current = pc;

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          socketRef.current?.emit('webrtc:ice-candidate', {
            targetId: peerId,
            candidate: event.candidate.toJSON(),
          });
        }
      };

      pc.ontrack = (event) => {
        const [stream] = event.streams;
        if (stream) {
          setRemoteStream(stream);
        } else {
          const fallbackStream = new MediaStream([event.track]);
          setRemoteStream(fallbackStream);
        }
      };

      pc.oniceconnectionstatechange = () => {
        const state = pc.iceConnectionState;
        if (state === 'failed' || state === 'closed') {
          if (sessionStateRef.current !== 'idle') {
            socketRef.current?.emit('mirror:stop', { targetId: peerId });
            resetToIdle('Peer connection closed.');
          }
        }
      };

      return pc;
    },
    [resetToIdle]
  );

  useEffect(() => {
    const queryServer =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('server')
        : null;
    const signalingUrl =
      queryServer ||
      (import.meta as unknown as { env?: { VITE_SIGNALING_URL?: string } }).env
        ?.VITE_SIGNALING_URL ||
      undefined;

    const socket = io(signalingUrl, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 1500,
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setIsConnected(true);
      setMySocketId(socket.id ?? null);
      socket.emit('device:register', {
        name: deviceNameRef.current,
        platform,
      });
    });

    socket.on('connect_error', () => {
      setIsConnected(false);
    });

    socket.on('disconnect', () => {
      setIsConnected(false);
    });

    socket.on('devices:list', (list: DeviceInfo[]) => {
      setDevices(list);
    });

    socket.on('mirror:incoming', (payload: IncomingRequest) => {
      if (sessionStateRef.current !== 'idle') {
        socket.emit('mirror:decline', { targetId: payload.fromId });
        return;
      }
      setErrorMessage(null);
      setStatusNote(null);
      setIncomingRequest(payload);
    });

    socket.on('mirror:cancelled', (payload: { fromId: string }) => {
      setIncomingRequest((prev) => (prev?.fromId === payload.fromId ? null : prev));
    });

    socket.on('mirror:declined', (payload: { peerId: string; peerName: string }) => {
      if (sessionStateRef.current === 'waiting') {
        resetToIdle(`${payload.peerName} declined the screen share request.`);
      }
    });

    socket.on('mirror:error', (payload: { message: string }) => {
      setErrorMessage(payload.message);
      if (sessionStateRef.current === 'waiting') {
        resetToIdle();
      }
    });

    socket.on('mirror:accepted', async (payload: { peerId: string; peerName: string }) => {
      const stream = localStreamRef.current;
      if (!stream) {
        socket.emit('mirror:stop', { targetId: payload.peerId });
        resetToIdle('Screen capture stream was lost before connecting.');
        return;
      }

      try {
        setActivePeer({ id: payload.peerId, name: payload.peerName });
        setSessionState('sharing');

        const pc = createPeerConnection(payload.peerId);
        stream.getTracks().forEach((track) => {
          pc.addTrack(track, stream);
        });

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        socket.emit('webrtc:offer', {
          targetId: payload.peerId,
          sdp: pc.localDescription,
        });
      } catch {
        socket.emit('mirror:stop', { targetId: payload.peerId });
        resetToIdle('Failed to initialize WebRTC connection.');
      }
    });

    socket.on('webrtc:offer', async (payload: { fromId: string; sdp: RTCSessionDescriptionInit }) => {
      try {
        const pc = createPeerConnection(payload.fromId);
        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));

        while (pendingIceRef.current.length > 0) {
          const queued = pendingIceRef.current.shift();
          if (queued) {
            await pc.addIceCandidate(new RTCIceCandidate(queued));
          }
        }

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        socket.emit('webrtc:answer', {
          targetId: payload.fromId,
          sdp: pc.localDescription,
        });
      } catch {
        socket.emit('mirror:stop', { targetId: payload.fromId });
        resetToIdle('Failed to negotiate incoming video stream.');
      }
    });

    socket.on('webrtc:answer', async (payload: { fromId: string; sdp: RTCSessionDescriptionInit }) => {
      try {
        const pc = pcRef.current;
        if (!pc) return;
        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));

        while (pendingIceRef.current.length > 0) {
          const queued = pendingIceRef.current.shift();
          if (queued) {
            await pc.addIceCandidate(new RTCIceCandidate(queued));
          }
        }
      } catch {
        socket.emit('mirror:stop', { targetId: payload.fromId });
        resetToIdle('Failed to complete WebRTC handshake.');
      }
    });

    socket.on(
      'webrtc:ice-candidate',
      async (payload: { fromId: string; candidate: RTCIceCandidateInit }) => {
        try {
          const pc = pcRef.current;
          if (!pc || !pc.remoteDescription) {
            pendingIceRef.current.push(payload.candidate);
            return;
          }
          await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } catch {
          // Ignore stale ICE candidates during teardown
        }
      }
    );

    socket.on('mirror:ended', () => {
      if (sessionStateRef.current !== 'idle') {
        resetToIdle('Screen sharing session ended.');
      }
    });

    return () => {
      cleanupWebRTC();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [cleanupWebRTC, createPeerConnection, platform, resetToIdle]);

  // Available devices excluding this browser session
  const availableDevices = useMemo(
    () => devices.filter((d) => d.id !== mySocketId),
    [devices, mySocketId]
  );

  // Clear selection automatically if selected device disconnects
  useEffect(() => {
    if (!selectedDeviceId) return;
    const stillPresent = availableDevices.some((d) => d.id === selectedDeviceId && !d.busy);
    if (!stillPresent) {
      setSelectedDeviceId(null);
    }
  }, [availableDevices, selectedDeviceId]);

  const updateDeviceName = useCallback((nextName: string) => {
    const trimmed = nextName.trim().replace(/\s+/g, ' ').slice(0, 28);
    if (!trimmed) return;
    setDeviceName(trimmed);
    try {
      sessionStorage.setItem('sm_device_name', trimmed);
    } catch {
      // ignore
    }
    socketRef.current?.emit('device:rename', { name: trimmed });
  }, []);

  const startShareScreen = useCallback(async () => {
    setErrorMessage(null);
    setStatusNote(null);

    if (!selectedDeviceId) return;
    const targetDevice = availableDevices.find((d) => d.id === selectedDeviceId);
    if (!targetDevice) {
      setErrorMessage('The selected device is no longer online.');
      return;
    }

    if (!window.isSecureContext) {
      setErrorMessage(
        'Screen sharing requires an HTTPS connection (or localhost). Open this app over HTTPS on your mobile browser to share your screen.'
      );
      return;
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      setErrorMessage(
        'Your current mobile browser does not support web screen capture (getDisplayMedia). On iPhone/iPad, use iOS Safari 16.4+ or receive screens from another device.'
      );
      return;
    }

    try {
      // Must be invoked directly from the user click handler for mobile browser gesture compliance
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
      });

      localStreamRef.current = stream;
      setLocalStream(stream);

      const [videoTrack] = stream.getVideoTracks();
      if (videoTrack) {
        videoTrack.onended = () => {
          const peer = activePeerRef.current;
          if (peer) {
            socketRef.current?.emit('mirror:stop', { targetId: peer.id });
          }
          resetToIdle('Screen sharing stopped.');
        };
      }

      setActivePeer({ id: targetDevice.id, name: targetDevice.name });
      setSessionState('waiting');
      socketRef.current?.emit('mirror:request', { targetId: targetDevice.id });
    } catch (err) {
      cleanupWebRTC();
      const error = err as DOMException;
      if (error?.name === 'NotAllowedError') {
        setErrorMessage(
          'Screen capture permission was denied or cancelled. Allow screen recording permission when prompted by your browser.'
        );
      } else if (error?.name === 'NotSupportedError' || error?.name === 'TypeError') {
        setErrorMessage(
          'Screen capture is restricted on this mobile browser or OS version. You can still select this device from another browser to receive a mirrored screen.'
        );
      } else if (error?.name === 'AbortError') {
        setErrorMessage('Screen selection was cancelled.');
      } else {
        setErrorMessage('Unable to start screen capture on this device.');
      }
    }
  }, [availableDevices, cleanupWebRTC, resetToIdle, selectedDeviceId]);

  const acceptIncoming = useCallback(() => {
    if (!incomingRequest) return;
    const req = incomingRequest;
    setIncomingRequest(null);
    setErrorMessage(null);
    setStatusNote(null);
    setActivePeer({ id: req.fromId, name: req.fromName });
    setSessionState('receiving');
    socketRef.current?.emit('mirror:accept', { targetId: req.fromId });
  }, [incomingRequest]);

  const declineIncoming = useCallback(() => {
    if (!incomingRequest) return;
    socketRef.current?.emit('mirror:decline', { targetId: incomingRequest.fromId });
    setIncomingRequest(null);
  }, [incomingRequest]);

  return {
    deviceName,
    platform,
    isConnected,
    captureSupported,
    availableDevices,
    selectedDeviceId,
    setSelectedDeviceId,
    sessionState,
    activePeer,
    incomingRequest,
    errorMessage,
    setErrorMessage,
    statusNote,
    setStatusNote,
    localStream,
    remoteStream,
    updateDeviceName,
    startShareScreen,
    stopMirroring,
    acceptIncoming,
    declineIncoming,
  };
}
