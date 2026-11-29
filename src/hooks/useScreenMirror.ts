import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isNativeMobileApp,
  startNativeAndroidScreenCapture,
} from '../services/nativeScreenCapture';
import { createSignalingClient, type SignalingClient } from '../services/signaling';
import type {
  ActivePeer,
  DeviceInfo,
  DevicePlatform,
  IncomingRequest,
  MirrorSessionState,
} from '../types';

const ICE_SERVERS: RTCConfiguration = {
  iceCandidatePoolSize: 4,
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    {
      urls: [
        'stun:openrelay.metered.ca:80',
        'turn:openrelay.metered.ca:80',
        'turn:openrelay.metered.ca:443',
        'turn:openrelay.metered.ca:443?transport=tcp',
      ],
      username: 'openrelayproject',
      credential: 'openrelayproject',
    },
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
  const [myId, setMyId] = useState<string | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [isSearching, setIsSearching] = useState(true);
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
  const isNativeAndroid = useMemo(() => isNativeMobileApp(), []);

  const captureStatus = useMemo(() => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
      return { supported: false, reason: 'Screen capture is unavailable in this environment.' };
    }

    if (isNativeAndroid) {
      return { supported: true, reason: null as string | null };
    }

    if (!window.isSecureContext) {
      return {
        supported: false,
        reason:
          'Screen sharing requires HTTPS (or localhost). You can still receive a mirrored screen here.',
      };
    }

    const legacyNavigator = navigator as Navigator & {
      getDisplayMedia?: (constraints?: DisplayMediaStreamOptions) => Promise<MediaStream>;
    };
    const hasDisplayMedia =
      (Boolean(navigator.mediaDevices) &&
        typeof navigator.mediaDevices.getDisplayMedia === 'function') ||
      typeof legacyNavigator.getDisplayMedia === 'function';

    if (hasDisplayMedia) {
      return { supported: true, reason: null as string | null };
    }

    const ua = navigator.userAgent || '';
    const isInAppWebView =
      /\bwv\b|FBAN|FBAV|Instagram|WhatsApp|Snapchat|Line\/|MicroMessenger/i.test(ua);

    if (isInAppWebView) {
      return {
        supported: false,
        reason:
          'In-app browsers (WhatsApp, Instagram, Facebook) block screen capture. Open this link in your main browser—or use this device to receive a screen.',
      };
    }

    if (platform === 'Android') {
      return {
        supported: false,
        reason:
          'Android mobile browsers (Chrome/Edge/Firefox) disable outgoing screen capture (getDisplayMedia) at the OS/browser level. You can still use this phone to receive a mirrored screen from a desktop or iOS Safari 16.4+.',
      };
    }

    if (platform === 'iOS') {
      return {
        supported: false,
        reason:
          'This iOS browser restricts screen capture. On iPhone/iPad, open this link in Apple Safari (iOS 16.4+), or use this device to receive a mirrored screen.',
      };
    }

    return {
      supported: false,
      reason:
        'This browser does not support screen capture (getDisplayMedia). You can still use this device to receive a mirrored screen.',
    };
  }, [platform, isNativeAndroid]);

  const captureSupported = captureStatus.supported;

  const signalingRef = useRef<SignalingClient | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const activePeerRef = useRef<ActivePeer | null>(null);
  const sessionStateRef = useRef<MirrorSessionState>('idle');
  const deviceNameRef = useRef<string>(deviceName);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const searchTimerRef = useRef<number | null>(null);
  const stopNativeCaptureRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    deviceNameRef.current = deviceName;
  }, [deviceName]);

  useEffect(() => {
    sessionStateRef.current = sessionState;
  }, [sessionState]);

  useEffect(() => {
    activePeerRef.current = activePeer;
  }, [activePeer]);

  const triggerSearchPulse = useCallback(() => {
    setIsSearching(true);
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current);
    }
    searchTimerRef.current = window.setTimeout(() => {
      setIsSearching(false);
    }, 1200);
  }, []);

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

    if (stopNativeCaptureRef.current) {
      const stopFn = stopNativeCaptureRef.current;
      stopNativeCaptureRef.current = null;
      void stopFn();
    }

    setLocalStream(null);
    setRemoteStream(null);
  }, []);

  const resetToIdle = useCallback(
    (note?: string) => {
      cleanupWebRTC();
      signalingRef.current?.setBusy(false);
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
      signalingRef.current?.cancelMirrorRequest(peer.id);
    } else if (peer) {
      signalingRef.current?.stopMirror(peer.id);
    }

    resetToIdle();
  }, [resetToIdle]);

  const createPeerConnection = useCallback(
    (peerId: string) => {
      if (typeof RTCPeerConnection === 'undefined') {
        throw new Error('WebRTC is not supported in this browser.');
      }
      if (pcRef.current) {
        pcRef.current.close();
      }

      const pc = new RTCPeerConnection(ICE_SERVERS);
      pcRef.current = pc;
      let iceRetried = false;

      pc.onicecandidate = (event) => {
        if (event.candidate && event.candidate.candidate) {
          signalingRef.current?.sendIceCandidate(peerId, event.candidate.toJSON());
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
        if (state === 'connected' || state === 'completed') {
          iceRetried = false;
          return;
        }
        if (state === 'failed') {
          if (!iceRetried && sessionStateRef.current === 'sharing') {
            iceRetried = true;
            try {
              pc.restartIce();
              return;
            } catch {
              // fall through to close
            }
          }
          if (sessionStateRef.current !== 'idle') {
            signalingRef.current?.stopMirror(peerId);
            setErrorMessage(
              'WebRTC peer connection could not reach the other device across networks. Check internet/Wi-Fi and try again.'
            );
            resetToIdle();
          }
        } else if (state === 'closed') {
          if (sessionStateRef.current !== 'idle') {
            signalingRef.current?.stopMirror(peerId);
            resetToIdle('Peer connection closed.');
          }
        }
      };

      return pc;
    },
    [resetToIdle]
  );

  useEffect(() => {
    let mounted = true;
    let activeClient: SignalingClient | null = null;

    createSignalingClient(deviceNameRef.current, platform, {
      onConnect: (selfId) => {
        if (!mounted) return;
        setIsConnected(true);
        setMyId(selfId);
        triggerSearchPulse();
      },
      onDisconnect: () => {
        if (!mounted) return;
        setIsConnected(false);
      },
      onDevicesList: (list) => {
        if (!mounted) return;
        setDevices(list);
      },
      onIncomingRequest: (payload) => {
        if (!mounted) return;
        if (sessionStateRef.current !== 'idle') {
          activeClient?.declineMirrorRequest(payload.fromId);
          return;
        }
        setErrorMessage(null);
        setStatusNote(null);
        setIncomingRequest(payload);
      },
      onCancelled: (payload) => {
        if (!mounted) return;
        setIncomingRequest((prev) => (prev?.fromId === payload.fromId ? null : prev));
      },
      onDeclined: (payload) => {
        if (!mounted) return;
        if (sessionStateRef.current === 'waiting') {
          resetToIdle(`${payload.peerName} declined the screen share request.`);
        }
      },
      onError: (payload) => {
        if (!mounted) return;
        setErrorMessage(payload.message);
        if (sessionStateRef.current === 'waiting') {
          resetToIdle();
        }
      },
      onAccepted: async (payload) => {
        if (!mounted) return;
        const stream = localStreamRef.current;
        if (!stream) {
          activeClient?.stopMirror(payload.peerId);
          resetToIdle('Screen capture stream was lost before connecting.');
          return;
        }

        try {
          activeClient?.setBusy(true);
          setActivePeer({ id: payload.peerId, name: payload.peerName });
          setSessionState('sharing');

          const pc = createPeerConnection(payload.peerId);
          stream.getTracks().forEach((track) => {
            pc.addTrack(track, stream);
          });

          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);

          if (pc.localDescription) {
            activeClient?.sendOffer(payload.peerId, pc.localDescription);
          }
        } catch {
          activeClient?.stopMirror(payload.peerId);
          resetToIdle('Failed to initialize WebRTC connection.');
        }
      },
      onOffer: async (payload) => {
        if (!mounted) return;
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

          if (pc.localDescription) {
            activeClient?.sendAnswer(payload.fromId, pc.localDescription);
          }
        } catch {
          activeClient?.stopMirror(payload.fromId);
          resetToIdle('Failed to negotiate incoming video stream.');
        }
      },
      onAnswer: async (payload) => {
        if (!mounted) return;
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
          activeClient?.stopMirror(payload.fromId);
          resetToIdle('Failed to complete WebRTC handshake.');
        }
      },
      onIceCandidate: async (payload) => {
        if (!mounted) return;
        if (!payload?.candidate?.candidate) return;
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
      },
      onEnded: () => {
        if (!mounted) return;
        if (sessionStateRef.current !== 'idle') {
          resetToIdle('Screen sharing session ended.');
        }
      },
    }).then((client) => {
      if (!mounted) {
        client.disconnect();
        return;
      }
      activeClient = client;
      signalingRef.current = client;
    });

    return () => {
      mounted = false;
      if (searchTimerRef.current !== null) {
        window.clearTimeout(searchTimerRef.current);
      }
      cleanupWebRTC();
      activeClient?.disconnect();
      signalingRef.current = null;
    };
  }, [cleanupWebRTC, createPeerConnection, platform, resetToIdle, triggerSearchPulse]);

  // Available devices excluding this browser session
  const availableDevices = useMemo(
    () => devices.filter((d) => d.id !== myId),
    [devices, myId]
  );

  // Clear selection automatically if selected device disconnects
  useEffect(() => {
    if (!selectedDeviceId) return;
    const stillPresent = availableDevices.some((d) => d.id === selectedDeviceId && !d.busy);
    if (!stillPresent) {
      setSelectedDeviceId(null);
    }
  }, [availableDevices, selectedDeviceId]);

  const refreshDevices = useCallback(() => {
    setErrorMessage(null);
    triggerSearchPulse();
    signalingRef.current?.refreshDevices();
  }, [triggerSearchPulse]);

  const updateDeviceName = useCallback((nextName: string) => {
    const trimmed = nextName.trim().replace(/\s+/g, ' ').slice(0, 28);
    if (!trimmed) return;
    setDeviceName(trimmed);
    try {
      sessionStorage.setItem('sm_device_name', trimmed);
    } catch {
      // ignore
    }
    signalingRef.current?.rename(trimmed);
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

    if (isNativeAndroid) {
      try {
        const { stream, stopNative } = await startNativeAndroidScreenCapture(() => {
          const peer = activePeerRef.current;
          if (peer) {
            signalingRef.current?.stopMirror(peer.id);
          }
          resetToIdle('Screen sharing stopped.');
        });

        stopNativeCaptureRef.current = stopNative;
        localStreamRef.current = stream;
        setLocalStream(stream);

        setActivePeer({ id: targetDevice.id, name: targetDevice.name });
        setSessionState('waiting');
        signalingRef.current?.sendMirrorRequest(targetDevice.id);
      } catch (err) {
        cleanupWebRTC();
        const msg = err instanceof Error ? err.message : String(err);
        if (/denied|cancelled/i.test(msg)) {
          setErrorMessage(
            'Screen capture permission was denied or cancelled. Tap Allow / Start now when Android asks to capture your screen.'
          );
        } else {
          setErrorMessage(msg || 'Unable to start native Android screen capture.');
        }
      }
      return;
    }

    if (!window.isSecureContext) {
      setErrorMessage(
        'Screen sharing requires an HTTPS connection (or localhost). Open this app over HTTPS on your mobile browser to share your screen.'
      );
      return;
    }

    const legacyNavigator = navigator as Navigator & {
      getDisplayMedia?: (constraints?: DisplayMediaStreamOptions) => Promise<MediaStream>;
    };
    const getDisplayMediaFn =
      navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function'
        ? navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices)
        : typeof legacyNavigator.getDisplayMedia === 'function'
        ? legacyNavigator.getDisplayMedia.bind(legacyNavigator)
        : null;

    if (!getDisplayMediaFn) {
      setErrorMessage(
        captureStatus.reason ||
          'This mobile browser restricts outgoing screen capture. You can still use it to receive a mirrored screen.'
      );
      return;
    }

    try {
      // Must be invoked directly from the user click handler for mobile browser gesture compliance
      const stream = await getDisplayMediaFn({
        video: true,
        audio: false,
      });

      localStreamRef.current = stream;
      setLocalStream(stream);

      const [videoTrack] = stream.getVideoTracks();
      if (videoTrack) {
        videoTrack.onended = () => {
          const peer = activePeerRef.current;
          if (peer) {
            signalingRef.current?.stopMirror(peer.id);
          }
          resetToIdle('Screen sharing stopped.');
        };
      }

      setActivePeer({ id: targetDevice.id, name: targetDevice.name });
      setSessionState('waiting');
      signalingRef.current?.sendMirrorRequest(targetDevice.id);
    } catch (err) {
      cleanupWebRTC();
      const error = err as DOMException;
      if (error?.name === 'NotAllowedError') {
        setErrorMessage(
          'Screen capture permission was denied or cancelled. Allow screen recording permission when prompted by your browser.'
        );
      } else if (error?.name === 'NotSupportedError' || error?.name === 'TypeError') {
        setErrorMessage(
          captureStatus.reason ||
            'Screen capture is restricted on this mobile browser or OS version. You can still select this device from another browser to receive a mirrored screen.'
        );
      } else if (error?.name === 'AbortError') {
        setErrorMessage('Screen selection was cancelled.');
      } else {
        setErrorMessage('Unable to start screen capture on this device.');
      }
    }
  }, [
    availableDevices,
    captureStatus.reason,
    cleanupWebRTC,
    isNativeAndroid,
    resetToIdle,
    selectedDeviceId,
  ]);

  const acceptIncoming = useCallback(() => {
    if (!incomingRequest) return;
    const req = incomingRequest;
    setIncomingRequest(null);
    setErrorMessage(null);
    setStatusNote(null);
    setActivePeer({ id: req.fromId, name: req.fromName });
    setSessionState('receiving');
    signalingRef.current?.acceptMirrorRequest(req.fromId);
  }, [incomingRequest]);

  const declineIncoming = useCallback(() => {
    if (!incomingRequest) return;
    signalingRef.current?.declineMirrorRequest(incomingRequest.fromId);
    setIncomingRequest(null);
  }, [incomingRequest]);

  return {
    deviceName,
    platform,
    isConnected,
    isSearching,
    captureSupported,
    captureLimitationReason: captureStatus.reason,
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
    refreshDevices,
    updateDeviceName,
    startShareScreen,
    stopMirroring,
    acceptIncoming,
    declineIncoming,
  };
}
