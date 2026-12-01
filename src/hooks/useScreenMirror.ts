import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isNativeMobileApp,
  setNativeCaptureQuality,
  startNativeDirectFrameStream,
  type CaptureQualityOptions,
} from '../services/nativeScreenCapture';
import { createSignalingClient, type SignalingClient } from '../services/signaling';
import type {
  ActivePeer,
  DeviceInfo,
  DevicePlatform,
  IncomingRequest,
  MirrorSessionState,
  StreamIssue,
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

type QualityTier = 'high' | 'medium' | 'low' | 'saver';

// Prioritize sharp readable text cleanly inside real-world Wi-Fi / 4G / 5G speeds
const NATIVE_QUALITY_TIERS: Record<QualityTier, CaptureQualityOptions> = {
  high: { maxDim: 1440, quality: 80, intervalMs: 55 },
  medium: { maxDim: 1280, quality: 74, intervalMs: 75 },
  low: { maxDim: 1080, quality: 68, intervalMs: 115 },
  saver: { maxDim: 854, quality: 60, intervalMs: 185 },
};

const WEB_BITRATE_TIERS: Record<
  QualityTier,
  { maxBitrate: number; scaleDown: number; maxFramerate: number }
> = {
  high: { maxBitrate: 2_800_000, scaleDown: 1, maxFramerate: 30 },
  medium: { maxBitrate: 1_400_000, scaleDown: 1, maxFramerate: 18 },
  low: { maxBitrate: 700_000, scaleDown: 1.25, maxFramerate: 10 },
  saver: { maxBitrate: 350_000, scaleDown: 1.5, maxFramerate: 6 },
};

// 16 KB max per RTCDataChannel message ensures universal WebKit <-> Chrome/Firefox SCTP delivery
const FRAME_CHUNK_SIZE = 16384;
const FRAME_HEADER_BYTES = 10; // [0..1]=0x48,0x4B ('HK'), [2..5]=frameId (u32), [6..7]=chunkIdx (u16), [8..9]=totalChunks (u16)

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
  const [hasRemoteFrames, setHasRemoteFrames] = useState(false);
  const [isLowNetwork, setIsLowNetwork] = useState(false);
  const [diagnosticIssue, setDiagnosticIssue] = useState<StreamIssue | null>(null);

  const platform = useMemo(() => detectPlatform(), []);
  const isNativeMobile = useMemo(() => isNativeMobileApp(), []);

  const captureStatus = useMemo(() => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
      return { supported: false, reason: 'Screen capture is unavailable in this environment.' };
    }

    if (isNativeMobile) {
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
  }, [platform, isNativeMobile]);

  const captureSupported = captureStatus.supported;

  const signalingRef = useRef<SignalingClient | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const frameChannelRef = useRef<RTCDataChannel | null>(null);
  const controlChannelRef = useRef<RTCDataChannel | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const activePeerRef = useRef<ActivePeer | null>(null);
  const sessionStateRef = useRef<MirrorSessionState>('idle');
  const deviceNameRef = useRef<string>(deviceName);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const searchTimerRef = useRef<number | null>(null);
  const stopNativeCaptureRef = useRef<(() => Promise<void>) | null>(null);
  const isNativeSessionRef = useRef(false);
  const statsTimerRef = useRef<number | null>(null);
  const heartbeatTimerRef = useRef<number | null>(null);
  const watchdogTimerRef = useRef<number | null>(null);
  const disconnectTimerRef = useRef<number | null>(null);
  const sessionStartedAtRef = useRef<number>(0);
  const hasIceConnectedOnceRef = useRef(false);
  const peerSupportsPongRef = useRef(false);
  const lastRxActivityAtRef = useRef<number>(0);
  const lastInboundActivityStatRef = useRef<{ bytes: number; frames: number } | null>(null);
  const lastSenderBufferStatRef = useRef<{ amount: number; at: number } | null>(null);
  const iceRetryCountRef = useRef(0);
  const lastIceRestartAtRef = useRef(0);
  const qualityTierRef = useRef<QualityTier>('high');
  const healthyStreakRef = useRef(0);
  const weakStreakRef = useRef(0);
  const congestedFramesRef = useRef(0);
  const lastRemotePacketStatRef = useRef<{ lost: number; received: number } | null>(null);

  const remoteCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const localPreviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const decodingRemoteRef = useRef(false);
  const decodingPreviewRef = useRef(false);
  const queuedRemoteSourceRef = useRef<Blob | string | null>(null);
  const queuedPreviewSourceRef = useRef<Blob | string | null>(null);
  const hasRemoteFramesRef = useRef(false);
  const pendingRemoteBlobRef = useRef<Blob | null>(null);
  const latestNativeBytesRef = useRef<Uint8Array | null>(null);
  const lastSentSignatureRef = useRef<string | null>(null);
  const lastSentAtRef = useRef(0);
  const pendingFlushTimerRef = useRef<number | null>(null);
  const nextFrameIdRef = useRef(1);
  const rxAssemblyRef = useRef<{
    frameId: number;
    total: number;
    received: number;
    chunks: (Uint8Array | null)[];
  } | null>(null);

  useEffect(() => {
    deviceNameRef.current = deviceName;
  }, [deviceName]);

  useEffect(() => {
    sessionStateRef.current = sessionState;
  }, [sessionState]);

  useEffect(() => {
    activePeerRef.current = activePeer;
  }, [activePeer]);

  const drawFrameOnCanvas = useCallback(
    async (
      canvas: HTMLCanvasElement | null,
      source: Blob | string,
      lockRef: { current: boolean },
      queueRef?: { current: Blob | string | null }
    ) => {
      if (!canvas) return;
      if (lockRef.current) {
        if (queueRef) {
          queueRef.current = source;
        }
        return;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      lockRef.current = true;
      try {
        let drawnWithBitmap = false;
        if (source instanceof Blob && typeof createImageBitmap === 'function') {
          try {
            const bitmap = await createImageBitmap(source);
            if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
              canvas.width = bitmap.width;
              canvas.height = bitmap.height;
            }
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(bitmap, 0, 0);
            bitmap.close();
            drawnWithBitmap = true;
          } catch {
            // Fall back to Image element decoding on WebViews where Blob createImageBitmap fails
          }
        }
        if (!drawnWithBitmap) {
          const url = source instanceof Blob ? URL.createObjectURL(source) : source;
          await new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              window.clearTimeout(safetyTimer);
              if (source instanceof Blob) URL.revokeObjectURL(url);
              resolve();
            };
            const safetyTimer = window.setTimeout(finish, 1500);
            const img = new Image();
            img.onload = () => {
              if (canvas.width !== img.naturalWidth || canvas.height !== img.naturalHeight) {
                canvas.width = img.naturalWidth || 540;
                canvas.height = img.naturalHeight || 960;
              }
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = 'high';
              ctx.drawImage(img, 0, 0);
              finish();
            };
            img.onerror = finish;
            img.src = url;
          });
        }
      } catch {
        // ignore transient decode error
      } finally {
        lockRef.current = false;
        if (queueRef && queueRef.current) {
          const nextSource = queueRef.current;
          queueRef.current = null;
          void drawFrameOnCanvas(canvas, nextSource, lockRef, queueRef);
        }
      }
    },
    []
  );

  const registerRemoteCanvas = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      remoteCanvasRef.current = canvas;
      if (canvas && pendingRemoteBlobRef.current) {
        const pending = pendingRemoteBlobRef.current;
        pendingRemoteBlobRef.current = null;
        void drawFrameOnCanvas(canvas, pending, decodingRemoteRef, queuedRemoteSourceRef);
      }
    },
    [drawFrameOnCanvas]
  );

  const registerLocalPreviewCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    localPreviewCanvasRef.current = canvas;
  }, []);

  const computeFrameSignature = (bytes: Uint8Array): string => {
    const len = bytes.byteLength;
    if (len < 32) return String(len);
    const step = Math.max(1, Math.floor(len / 24));
    let hash = len;
    for (let i = 0; i < len; i += step) {
      hash = ((hash << 5) - hash + bytes[i]) | 0;
    }
    return `${len}:${hash}:${bytes[len - 4]}`;
  };

  const sendNativeFrameOverChannel = useCallback(
    (jpegBytes: Uint8Array, forceSend = false) => {
      const dc = frameChannelRef.current;
      if (!dc || dc.readyState !== 'open') return;

      const now = Date.now();
      const sig = computeFrameSignature(jpegBytes);
      // Skip duplicate static frames for 1.1s to save ~95% bandwidth on weak networks
      if (
        !forceSend &&
        sig === lastSentSignatureRef.current &&
        now - lastSentAtRef.current < 1100
      ) {
        return;
      }

      if (dc.bufferedAmount > 750_000) {
        congestedFramesRef.current += 1;
        if (pendingFlushTimerRef.current === null) {
          pendingFlushTimerRef.current = window.setTimeout(() => {
            pendingFlushTimerRef.current = null;
            if (latestNativeBytesRef.current) {
              sendNativeFrameOverChannel(latestNativeBytesRef.current, true);
            }
          }, 110);
        }
        return;
      }

      try {
        const frameId = nextFrameIdRef.current++;
        const totalChunks = Math.max(
          1,
          Math.ceil(jpegBytes.byteLength / FRAME_CHUNK_SIZE)
        );
        for (let idx = 0; idx < totalChunks; idx += 1) {
          const start = idx * FRAME_CHUNK_SIZE;
          const end = Math.min(jpegBytes.byteLength, start + FRAME_CHUNK_SIZE);
          const sliceLen = end - start;
          const packet = new Uint8Array(FRAME_HEADER_BYTES + sliceLen);
          packet[0] = 0x48; // 'H'
          packet[1] = 0x4b; // 'K'
          const view = new DataView(packet.buffer);
          view.setUint32(2, frameId, false);
          view.setUint16(6, idx, false);
          view.setUint16(8, totalChunks, false);
          packet.set(jpegBytes.subarray(start, end), FRAME_HEADER_BYTES);
          dc.send(packet.buffer);
        }
        lastSentSignatureRef.current = sig;
        lastSentAtRef.current = now;
      } catch {
        congestedFramesRef.current += 1;
      }
    },
    []
  );

  const triggerSearchPulse = useCallback(() => {
    setIsSearching(true);
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current);
    }
    searchTimerRef.current = window.setTimeout(() => {
      setIsSearching(false);
    }, 1200);
  }, []);

  const sendNetStatusToPeer = useCallback((low: boolean) => {
    const ch = controlChannelRef.current;
    if (ch && ch.readyState === 'open') {
      try {
        ch.send(JSON.stringify({ type: 'net', low }));
      } catch {
        // ignore
      }
    }
  }, []);

  const applySenderTier = useCallback(
    async (pc: RTCPeerConnection, tier: QualityTier) => {
      if (qualityTierRef.current === tier) return;
      qualityTierRef.current = tier;

      const low = tier === 'saver';
      setIsLowNetwork(low);
      sendNetStatusToPeer(low);

      if (isNativeSessionRef.current) {
        await setNativeCaptureQuality(NATIVE_QUALITY_TIERS[tier]);
        return;
      }

      const preset = WEB_BITRATE_TIERS[tier];
      const videoSender = pc
        .getSenders()
        .find((s) => s.track && s.track.kind === 'video');
      if (videoSender) {
        try {
          const params = videoSender.getParameters();
          if (!params.encodings || params.encodings.length === 0) {
            params.encodings = [{}];
          }
          params.encodings[0].maxBitrate = preset.maxBitrate;
          params.encodings[0].scaleResolutionDownBy = preset.scaleDown;
          params.encodings[0].maxFramerate = preset.maxFramerate;
          params.degradationPreference =
            tier === 'high' ? 'balanced' : 'maintain-resolution';
          await videoSender.setParameters(params);
        } catch {
          // Some browsers restrict runtime parameter updates
        }
      }
    },
    [sendNetStatusToPeer]
  );

  const startAdaptiveNetworkMonitor = useCallback(
    (pc: RTCPeerConnection, role: 'sender' | 'receiver') => {
      if (statsTimerRef.current !== null) {
        window.clearInterval(statsTimerRef.current);
      }
      qualityTierRef.current = 'high';
      healthyStreakRef.current = 0;
      weakStreakRef.current = 0;
      congestedFramesRef.current = 0;
      lastRemotePacketStatRef.current = null;
      setIsLowNetwork(false);
      const monitorStartedAt = Date.now();

      statsTimerRef.current = window.setInterval(async () => {
        if (pc.connectionState === 'closed' || pc.iceConnectionState === 'closed') return;

        let rttMs = 0;
        let lossRate = 0;
        let outBitrate = Infinity;
        const pastGracePeriod = Date.now() - monitorStartedAt > 6000;

        try {
          const stats = await pc.getStats();
          let selectedPairId: string | null = null;
          stats.forEach((report) => {
            if (report.type === 'transport' && report.selectedCandidatePairId) {
              selectedPairId = report.selectedCandidatePairId;
            }
          });

          stats.forEach((report) => {
            if (
              report.type === 'candidate-pair' &&
              report.state === 'succeeded' &&
              (selectedPairId ? report.id === selectedPairId : Boolean(report.nominated))
            ) {
              if (typeof report.currentRoundTripTime === 'number') {
                rttMs = Math.max(rttMs, report.currentRoundTripTime * 1000);
              }
              if (
                pastGracePeriod &&
                role === 'sender' &&
                !isNativeSessionRef.current &&
                typeof report.availableOutgoingBitrate === 'number' &&
                report.availableOutgoingBitrate > 0
              ) {
                outBitrate = report.availableOutgoingBitrate;
              }
            }
            if (report.type === 'remote-inbound-rtp' && report.kind === 'video') {
              if (typeof report.roundTripTime === 'number') {
                rttMs = Math.max(rttMs, report.roundTripTime * 1000);
              }
            }
            if (report.type === 'inbound-rtp' && report.kind === 'video') {
              const lost = Number(report.packetsLost || 0);
              const recv = Number(report.packetsReceived || 0);
              const bytes = Number(report.bytesReceived || 0);
              const frames = Number(report.framesDecoded || 0);

              const prevActivity = lastInboundActivityStatRef.current;
              if (
                prevActivity &&
                (bytes > prevActivity.bytes || frames > prevActivity.frames)
              ) {
                lastRxActivityAtRef.current = Date.now();
                hasIceConnectedOnceRef.current = true;
                setDiagnosticIssue((prev) =>
                  prev && /reconnecting|no stream data|stalled|longer/i.test(prev.message)
                    ? null
                    : prev
                );
              }
              lastInboundActivityStatRef.current = { bytes, frames };

              const prev = lastRemotePacketStatRef.current;
              if (prev) {
                const dLost = Math.max(0, lost - prev.lost);
                const dRecv = Math.max(0, recv - prev.received);
                const total = dLost + dRecv;
                if (total > 15) {
                  lossRate = dLost / total;
                }
              }
              lastRemotePacketStatRef.current = { lost, received: recv };
            }
          });
        } catch {
          // ignore transient stats error
        }

        const dcBuffered = frameChannelRef.current?.bufferedAmount ?? 0;
        const droppedBurst = congestedFramesRef.current;
        congestedFramesRef.current = 0;

        const isSevere =
          dcBuffered > 1_650_000 ||
          droppedBurst >= 8 ||
          rttMs > 1000 ||
          lossRate > 0.12 ||
          outBitrate < 320_000;

        const isWeak =
          !isSevere &&
          (dcBuffered > 1_200_000 ||
            droppedBurst >= 6 ||
            rttMs > 750 ||
            lossRate > 0.08 ||
            outBitrate < 550_000);

        const isModerate =
          !isSevere &&
          !isWeak &&
          (dcBuffered > 750_000 ||
            droppedBurst >= 3 ||
            rttMs > 480 ||
            lossRate > 0.03 ||
            outBitrate < 1_100_000);

        if (role === 'sender') {
          if (isSevere || isWeak) {
            healthyStreakRef.current = 0;
            weakStreakRef.current += 1;
            // Require 2 consecutive weak readings (3s) so scroll bursts never trigger false Low network
            if (weakStreakRef.current >= 2) {
              if (isSevere) {
                const nextDown: QualityTier =
                  qualityTierRef.current === 'high'
                    ? 'medium'
                    : qualityTierRef.current === 'medium'
                    ? 'low'
                    : 'saver';
                await applySenderTier(pc, nextDown);
              } else if (qualityTierRef.current === 'high' || qualityTierRef.current === 'medium') {
                await applySenderTier(pc, 'low');
              }
            } else if (qualityTierRef.current === 'high') {
              await applySenderTier(pc, 'medium');
            }
          } else if (isModerate) {
            healthyStreakRef.current = 0;
            weakStreakRef.current = 0;
            if (qualityTierRef.current === 'high') {
              await applySenderTier(pc, 'medium');
            }
          } else {
            weakStreakRef.current = 0;
            healthyStreakRef.current += 1;
            if (healthyStreakRef.current >= 3) {
              healthyStreakRef.current = 0;
              if (qualityTierRef.current === 'saver') {
                await applySenderTier(pc, 'low');
              } else if (qualityTierRef.current === 'low') {
                await applySenderTier(pc, 'medium');
              } else if (qualityTierRef.current === 'medium') {
                await applySenderTier(pc, 'high');
              }
            }
          }
        } else {
          // Receiver relies primarily on sender's net signal; only warn locally on sustained heavy loss/RTT and auto-clear on recovery
          if (isSevere || lossRate > 0.08 || rttMs > 900) {
            healthyStreakRef.current = 0;
            weakStreakRef.current += 1;
            if (weakStreakRef.current >= 2) {
              setIsLowNetwork(true);
            }
          } else {
            weakStreakRef.current = 0;
            healthyStreakRef.current += 1;
            if (healthyStreakRef.current >= 3 && lossRate < 0.02 && rttMs < 500) {
              healthyStreakRef.current = 0;
              setIsLowNetwork(false);
            }
          }
        }
      }, 1500);
    },
    [applySenderTier]
  );

  const cleanupWebRTC = useCallback(() => {
    pendingIceRef.current = [];
    isNativeSessionRef.current = false;

    if (pendingFlushTimerRef.current !== null) {
      window.clearTimeout(pendingFlushTimerRef.current);
      pendingFlushTimerRef.current = null;
    }
    if (disconnectTimerRef.current !== null) {
      window.clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = null;
    }
    if (heartbeatTimerRef.current !== null) {
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (watchdogTimerRef.current !== null) {
      window.clearInterval(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
    lastSentSignatureRef.current = null;
    lastSentAtRef.current = 0;
    sessionStartedAtRef.current = 0;
    hasIceConnectedOnceRef.current = false;
    peerSupportsPongRef.current = false;
    lastRxActivityAtRef.current = 0;
    lastInboundActivityStatRef.current = null;
    lastSenderBufferStatRef.current = null;
    iceRetryCountRef.current = 0;
    lastIceRestartAtRef.current = 0;

    if (statsTimerRef.current !== null) {
      window.clearInterval(statsTimerRef.current);
      statsTimerRef.current = null;
    }

    if (frameChannelRef.current) {
      frameChannelRef.current.onmessage = null;
      frameChannelRef.current.onopen = null;
      frameChannelRef.current.onclose = null;
      try {
        frameChannelRef.current.close();
      } catch {
        // ignore
      }
      frameChannelRef.current = null;
    }

    if (controlChannelRef.current) {
      controlChannelRef.current.onmessage = null;
      controlChannelRef.current.onopen = null;
      controlChannelRef.current.onclose = null;
      try {
        controlChannelRef.current.close();
      } catch {
        // ignore
      }
      controlChannelRef.current = null;
    }

    if (pcRef.current) {
      pcRef.current.onicecandidate = null;
      pcRef.current.ontrack = null;
      pcRef.current.ondatachannel = null;
      pcRef.current.oniceconnectionstatechange = null;
      pcRef.current.onconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        track.onmute = null;
        track.onunmute = null;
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
    hasRemoteFramesRef.current = false;
    pendingRemoteBlobRef.current = null;
    queuedRemoteSourceRef.current = null;
    queuedPreviewSourceRef.current = null;
    latestNativeBytesRef.current = null;
    rxAssemblyRef.current = null;
    setHasRemoteFrames(false);
    setIsLowNetwork(false);
    setDiagnosticIssue(null);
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

  const triggerIceRestart = useCallback(
    (peerId: string, reasonMessage: string) => {
      const pc = pcRef.current;
      if (!pc || pc.signalingState === 'closed' || pc.connectionState === 'closed') {
        return false;
      }

      const now = Date.now();
      if (now - lastIceRestartAtRef.current < 8000) return true;
      if (iceRetryCountRef.current >= 6) return false;

      if (sessionStateRef.current === 'sharing') {
        // Never interrupt an active offer/answer handshake before it reaches stable state
        if (pc.signalingState !== 'stable') {
          return true;
        }
        lastIceRestartAtRef.current = now;
        iceRetryCountRef.current += 1;
        setDiagnosticIssue({ message: reasonMessage, severity: 'warning' });
        try {
          if (typeof pc.restartIce === 'function') {
            pc.restartIce();
          }
          void pc
            .createOffer({ iceRestart: true })
            .then((offer) => pc.setLocalDescription(offer))
            .then(() => {
              if (pc.localDescription && pcRef.current === pc) {
                signalingRef.current?.sendOffer(peerId, pc.localDescription);
              }
            })
            .catch(() => {});
          return true;
        } catch {
          return false;
        }
      }

      if (sessionStateRef.current === 'receiving') {
        lastIceRestartAtRef.current = now;
        iceRetryCountRef.current += 1;
        setDiagnosticIssue({ message: reasonMessage, severity: 'warning' });
        signalingRef.current?.requestIceRestart(peerId);
        return true;
      }

      return false;
    },
    []
  );

  const startSessionKeepAliveAndWatchdog = useCallback(
    (peerId: string, role: 'sender' | 'receiver') => {
      if (heartbeatTimerRef.current !== null) {
        window.clearInterval(heartbeatTimerRef.current);
      }
      if (watchdogTimerRef.current !== null) {
        window.clearInterval(watchdogTimerRef.current);
      }

      const startedAt = Date.now();
      sessionStartedAtRef.current = startedAt;
      lastRxActivityAtRef.current = startedAt;
      lastSenderBufferStatRef.current = null;

      // 3-second control heartbeat keeps NAT/TURN UDP bindings alive even when screen is static
      heartbeatTimerRef.current = window.setInterval(() => {
        const ch = controlChannelRef.current;
        if (ch && ch.readyState === 'open') {
          try {
            ch.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
          } catch {
            // ignore
          }
        }
      }, 3000);

      watchdogTimerRef.current = window.setInterval(() => {
        const pc = pcRef.current;
        if (!pc || pc.connectionState === 'closed' || sessionStateRef.current === 'idle') {
          return;
        }

        const now = Date.now();
        const connectedOnce = hasIceConnectedOnceRef.current;

        if (role === 'sender') {
          if (!connectedOnce) {
            // Give initial ICE / TURN handshake 16s to connect before retrying
            if (
              now - sessionStartedAtRef.current > 16000 &&
              pc.signalingState === 'stable' &&
              pc.iceConnectionState !== 'connected' &&
              pc.iceConnectionState !== 'completed'
            ) {
              triggerIceRestart(peerId, 'Connection taking longer — retrying...');
            }
            return;
          }

          const dc = frameChannelRef.current;
          if (isNativeSessionRef.current && dc) {
            if (dc.readyState === 'closed' || dc.readyState === 'closing') {
              triggerIceRestart(peerId, 'Stream channel closed — reconnecting...');
              return;
            }
            if (dc.readyState === 'open' && dc.bufferedAmount > 950_000) {
              const prev = lastSenderBufferStatRef.current;
              if (!prev) {
                lastSenderBufferStatRef.current = { amount: dc.bufferedAmount, at: now };
              } else if (dc.bufferedAmount < prev.amount - 50_000) {
                // Buffer is draining normally; update baseline without restarting
                lastSenderBufferStatRef.current = { amount: dc.bufferedAmount, at: now };
              } else if (now - prev.at > 8000) {
                lastSenderBufferStatRef.current = { amount: dc.bufferedAmount, at: now };
                triggerIceRestart(peerId, 'Upload stalled — refreshing connection...');
                return;
              }
            } else {
              lastSenderBufferStatRef.current = null;
            }
          }
          return;
        }

        // Receiver watchdog:
        // 1) Never interrupt initial ICE/TURN/DTLS negotiation in the first 16 seconds
        if (!connectedOnce) {
          if (
            now - sessionStartedAtRef.current > 16000 &&
            pc.iceConnectionState !== 'connected' &&
            pc.iceConnectionState !== 'completed'
          ) {
            triggerIceRestart(peerId, 'Connection taking longer — retrying...');
          }
          return;
        }

        // 2) Once connected, gently nudge sender at 7s idle, and restart only at > 12s genuine stall
        if (pc.iceConnectionState === 'checking' || pc.iceConnectionState === 'new') {
          return;
        }

        const idleMs = now - lastRxActivityAtRef.current;
        if (idleMs > 7000) {
          const ch = controlChannelRef.current;
          if (ch && ch.readyState === 'open') {
            try {
              ch.send(JSON.stringify({ type: 'need-frame' }));
              ch.send(JSON.stringify({ type: 'ping', ts: now }));
            } catch {
              // ignore
            }
          }
        }

        const iceHealthy =
          pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
        const channelClosed = frameChannelRef.current?.readyState === 'closed';
        const genuineStall =
          channelClosed ||
          !iceHealthy ||
          (peerSupportsPongRef.current && idleMs > 12000);

        if (idleMs > 12000 && genuineStall) {
          triggerIceRestart(peerId, 'No stream data received — reconnecting...');
        }
      }, 2500);
    },
    [triggerIceRestart]
  );

  const attachControlChannel = useCallback(
    (channel: RTCDataChannel) => {
      controlChannelRef.current = channel;
      channel.onopen = () => {
        lastRxActivityAtRef.current = Date.now();
        try {
          channel.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        } catch {
          // ignore
        }
      };
      channel.onmessage = (evt) => {
        if (typeof evt.data !== 'string') return;
        lastRxActivityAtRef.current = Date.now();
        peerSupportsPongRef.current = true;
        try {
          const msg = JSON.parse(evt.data) as {
            type?: string;
            low?: boolean;
            ts?: number;
            message?: string;
            resolved?: boolean;
          };
          if (msg.type === 'net') {
            setIsLowNetwork(Boolean(msg.low));
          } else if (msg.type === 'ping') {
            if (channel.readyState === 'open') {
              try {
                channel.send(JSON.stringify({ type: 'pong', ts: msg.ts }));
              } catch {
                // ignore
              }
            }
          } else if (msg.type === 'pong') {
            setDiagnosticIssue((prev) =>
              prev && /reconnecting|no stream data|stalled|longer/i.test(prev.message)
                ? null
                : prev
            );
          } else if (msg.type === 'need-frame') {
            if (latestNativeBytesRef.current) {
              sendNativeFrameOverChannel(latestNativeBytesRef.current, true);
            }
          } else if (msg.type === 'issue') {
            if (msg.resolved) {
              setDiagnosticIssue(null);
            } else if (msg.message) {
              setDiagnosticIssue({ message: msg.message, severity: 'warning' });
            }
          }
        } catch {
          // ignore malformed control message
        }
      };
    },
    [sendNativeFrameOverChannel]
  );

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

      pc.onicecandidate = (event) => {
        if (event.candidate && event.candidate.candidate) {
          signalingRef.current?.sendIceCandidate(peerId, event.candidate.toJSON());
        }
      };

      pc.ontrack = (event) => {
        lastRxActivityAtRef.current = Date.now();
        hasIceConnectedOnceRef.current = true;
        setDiagnosticIssue((prev) =>
          prev && /reconnecting|no stream data|stalled|longer/i.test(prev.message) ? null : prev
        );
        const [stream] = event.streams;
        if (stream) {
          setRemoteStream(stream);
        } else {
          const fallbackStream = new MediaStream([event.track]);
          setRemoteStream(fallbackStream);
        }
      };

      pc.ondatachannel = (event) => {
        const ch = event.channel;
        if (ch.label === 'screen-frames') {
          ch.binaryType = 'arraybuffer';
          frameChannelRef.current = ch;

          const deliverCompleteBlob = (blob: Blob) => {
            lastRxActivityAtRef.current = Date.now();
            hasIceConnectedOnceRef.current = true;
            setDiagnosticIssue((prev) =>
              prev && /reconnecting|no stream data|stalled|longer/i.test(prev.message) ? null : prev
            );
            if (!hasRemoteFramesRef.current) {
              hasRemoteFramesRef.current = true;
              setHasRemoteFrames(true);
            }
            if (remoteCanvasRef.current) {
              void drawFrameOnCanvas(
                remoteCanvasRef.current,
                blob,
                decodingRemoteRef,
                queuedRemoteSourceRef
              );
            } else {
              pendingRemoteBlobRef.current = blob;
            }
          };

          const handleIncomingBuffer = (buf: ArrayBuffer) => {
            lastRxActivityAtRef.current = Date.now();
            const bytes = new Uint8Array(buf);
            if (bytes.length < 4) return;

            // Backwards-compatible raw JPEG frame check (0xFF 0xD8)
            if (bytes[0] === 0xff && bytes[1] === 0xd8) {
              deliverCompleteBlob(new Blob([bytes], { type: 'image/jpeg' }));
              return;
            }

            // Chunked frame format: 'HK' magic + frameId(4) + chunkIdx(2) + totalChunks(2) + payload
            if (bytes.length > FRAME_HEADER_BYTES && bytes[0] === 0x48 && bytes[1] === 0x4b) {
              const view = new DataView(buf, bytes.byteOffset, FRAME_HEADER_BYTES);
              const frameId = view.getUint32(2, false);
              const chunkIdx = view.getUint16(6, false);
              const totalChunks = view.getUint16(8, false);

              if (totalChunks === 0 || chunkIdx >= totalChunks) return;

              const payload = bytes.subarray(FRAME_HEADER_BYTES);
              if (totalChunks === 1) {
                deliverCompleteBlob(
                  new Blob([payload.slice()], { type: 'image/jpeg' })
                );
                return;
              }

              let asm = rxAssemblyRef.current;
              if (!asm || asm.frameId !== frameId || asm.total !== totalChunks) {
                asm = {
                  frameId,
                  total: totalChunks,
                  received: 0,
                  chunks: new Array<Uint8Array | null>(totalChunks).fill(null),
                };
                rxAssemblyRef.current = asm;
              }

              if (!asm.chunks[chunkIdx]) {
                asm.chunks[chunkIdx] = payload;
                asm.received += 1;
              }

              if (asm.received === asm.total) {
                rxAssemblyRef.current = null;
                let totalLen = 0;
                for (let i = 0; i < asm.chunks.length; i += 1) {
                  totalLen += asm.chunks[i]?.length ?? 0;
                }
                const assembled = new Uint8Array(totalLen);
                let offset = 0;
                for (let i = 0; i < asm.chunks.length; i += 1) {
                  const part = asm.chunks[i];
                  if (part) {
                    assembled.set(part, offset);
                    offset += part.length;
                  }
                }
                deliverCompleteBlob(new Blob([assembled], { type: 'image/jpeg' }));
              }
            }
          };

          ch.onmessage = (msgEvt) => {
            if (msgEvt.data instanceof ArrayBuffer) {
              handleIncomingBuffer(msgEvt.data);
            } else if (msgEvt.data instanceof Blob) {
              void msgEvt.data.arrayBuffer().then(handleIncomingBuffer).catch(() => {});
            }
          };
          ch.onclose = () => {
            if (sessionStateRef.current === 'receiving' && hasIceConnectedOnceRef.current) {
              triggerIceRestart(peerId, 'Stream channel interrupted — reconnecting...');
            }
          };
        } else if (ch.label === 'control') {
          attachControlChannel(ch);
        }
      };

      const markPeerConnected = () => {
        hasIceConnectedOnceRef.current = true;
        iceRetryCountRef.current = 0;
        lastRxActivityAtRef.current = Date.now();
        if (disconnectTimerRef.current !== null) {
          window.clearTimeout(disconnectTimerRef.current);
          disconnectTimerRef.current = null;
        }
        setDiagnosticIssue((prev) =>
          prev && /network|reconnecting|stalled|channel|longer|dropped/i.test(prev.message)
            ? null
            : prev
        );
      };

      pc.onconnectionstatechange = () => {
        const connState = pc.connectionState;
        if (connState === 'connected') {
          markPeerConnected();
        } else if (connState === 'failed') {
          if (triggerIceRestart(peerId, 'Connection dropped — reconnecting...')) {
            return;
          }
        }
      };

      pc.oniceconnectionstatechange = () => {
        const state = pc.iceConnectionState;
        if (state === 'connected' || state === 'completed') {
          markPeerConnected();
          return;
        }

        if (state === 'disconnected') {
          if (hasIceConnectedOnceRef.current) {
            setDiagnosticIssue({
              message: 'Network interrupted — reconnecting...',
              severity: 'warning',
            });
          }
          if (disconnectTimerRef.current === null) {
            disconnectTimerRef.current = window.setTimeout(() => {
              disconnectTimerRef.current = null;
              if (
                pcRef.current === pc &&
                (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed')
              ) {
                triggerIceRestart(peerId, 'Network interrupted — restarting connection...');
              }
            }, 3500);
          }
          return;
        }

        if (state === 'failed') {
          if (disconnectTimerRef.current !== null) {
            window.clearTimeout(disconnectTimerRef.current);
            disconnectTimerRef.current = null;
          }
          if (triggerIceRestart(peerId, 'Connection dropped — reconnecting...')) {
            return;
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
    [attachControlChannel, drawFrameOnCanvas, resetToIdle, triggerIceRestart]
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
        const nativeMode = isNativeSessionRef.current;

        if (!nativeMode && !stream) {
          activeClient?.stopMirror(payload.peerId);
          resetToIdle('Screen capture stream was lost before connecting.');
          return;
        }

        try {
          activeClient?.setBusy(true);
          setActivePeer({ id: payload.peerId, name: payload.peerName });
          setSessionState('sharing');

          const pc = createPeerConnection(payload.peerId);

          const ctrlChannel = pc.createDataChannel('control', { ordered: true });
          attachControlChannel(ctrlChannel);

          if (nativeMode) {
            const frameChannel = pc.createDataChannel('screen-frames', {
              ordered: true,
            });
            frameChannel.binaryType = 'arraybuffer';
            frameChannel.onopen = () => {
              if (latestNativeBytesRef.current) {
                sendNativeFrameOverChannel(latestNativeBytesRef.current, true);
              }
            };
            frameChannelRef.current = frameChannel;
          } else if (stream) {
            stream.getTracks().forEach((track) => {
              pc.addTrack(track, stream);
            });
          }

          startAdaptiveNetworkMonitor(pc, 'sender');
          startSessionKeepAliveAndWatchdog(payload.peerId, 'sender');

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
          const canReusePc =
            pcRef.current &&
            pcRef.current.signalingState !== 'closed' &&
            activePeerRef.current?.id === payload.fromId &&
            sessionStateRef.current === 'receiving';
          const pc = canReusePc ? pcRef.current! : createPeerConnection(payload.fromId);
          if (!canReusePc) {
            startAdaptiveNetworkMonitor(pc, 'receiver');
            startSessionKeepAliveAndWatchdog(payload.fromId, 'receiver');
          } else {
            lastRxActivityAtRef.current = Date.now();
            rxAssemblyRef.current = null;
          }

          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));

          while (pendingIceRef.current.length > 0) {
            const queued = pendingIceRef.current.shift();
            if (queued) {
              try {
                await pc.addIceCandidate(new RTCIceCandidate(queued));
              } catch {
                // Ignore stale pre-restart candidate
              }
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
              try {
                await pc.addIceCandidate(new RTCIceCandidate(queued));
              } catch {
                // Ignore stale pre-restart candidate
              }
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
        const pc = pcRef.current;
        if (!pc || !pc.remoteDescription) {
          if (pendingIceRef.current.length < 50) {
            pendingIceRef.current.push(payload.candidate);
          }
          return;
        }
        try {
          await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } catch {
          // If candidate arrived slightly ahead of an ICE-restart offer, buffer for the upcoming offer
          if (pendingIceRef.current.length < 30) {
            pendingIceRef.current.push(payload.candidate);
          }
        }
      },
      onIceRestartRequest: (payload) => {
        if (!mounted) return;
        if (
          sessionStateRef.current === 'sharing' &&
          activePeerRef.current?.id === payload.fromId
        ) {
          triggerIceRestart(payload.fromId, 'Refreshing connection for viewer...');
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
  }, [
    attachControlChannel,
    cleanupWebRTC,
    createPeerConnection,
    platform,
    resetToIdle,
    sendNativeFrameOverChannel,
    startAdaptiveNetworkMonitor,
    startSessionKeepAliveAndWatchdog,
    triggerIceRestart,
    triggerSearchPulse,
  ]);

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

    if (isNativeMobile) {
      try {
        isNativeSessionRef.current = true;
        const { stopNative } = await startNativeDirectFrameStream(
          (jpegBytes, base64) => {
            latestNativeBytesRef.current = jpegBytes;
            sendNativeFrameOverChannel(jpegBytes);

            // Only draw small local preview while app itself is visible in foreground
            if (
              document.visibilityState === 'visible' &&
              localPreviewCanvasRef.current &&
              sessionStateRef.current === 'sharing'
            ) {
              void drawFrameOnCanvas(
                localPreviewCanvasRef.current,
                `data:image/jpeg;base64,${base64}`,
                decodingPreviewRef,
                queuedPreviewSourceRef
              );
            }
          },
          () => {
            const peer = activePeerRef.current;
            if (peer) {
              signalingRef.current?.stopMirror(peer.id);
            }
            resetToIdle('Screen sharing stopped.');
          },
          (issue) => {
            if (issue.resolved) {
              setDiagnosticIssue(null);
            } else {
              setDiagnosticIssue({ message: issue.message, severity: 'warning' });
            }
            const ch = controlChannelRef.current;
            if (ch && ch.readyState === 'open') {
              try {
                ch.send(
                  JSON.stringify({
                    type: 'issue',
                    message: issue.message,
                    resolved: Boolean(issue.resolved),
                  })
                );
              } catch {
                // ignore
              }
            }
          }
        );

        stopNativeCaptureRef.current = stopNative;
        setActivePeer({ id: targetDevice.id, name: targetDevice.name });
        setSessionState('waiting');
        signalingRef.current?.sendMirrorRequest(targetDevice.id);
      } catch (err) {
        cleanupWebRTC();
        const msg = err instanceof Error ? err.message : String(err);
        if (/denied|cancelled/i.test(msg)) {
          setErrorMessage(
            'Screen capture permission was denied or cancelled. Tap Allow / Start when prompted to capture your screen.'
          );
        } else {
          setErrorMessage(msg || 'Unable to start native screen capture.');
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
      const stream = await getDisplayMediaFn(
        platform === 'iOS'
          ? { video: true, audio: false }
          : {
              video: {
                width: { ideal: 1920 },
                height: { ideal: 1080 },
                frameRate: { ideal: 30 },
              },
              audio: false,
            }
      );

      isNativeSessionRef.current = false;
      localStreamRef.current = stream;
      setLocalStream(stream);

      const [videoTrack] = stream.getVideoTracks();
      if (videoTrack) {
        if ('contentHint' in videoTrack) {
          try {
            videoTrack.contentHint = 'text';
          } catch {
            // ignore if read-only in older browser
          }
        }
        videoTrack.onmute = () => {
          const msg = 'Screen capture paused by phone or browser';
          setDiagnosticIssue({ message: msg, severity: 'warning' });
          const ch = controlChannelRef.current;
          if (ch && ch.readyState === 'open') {
            try {
              ch.send(JSON.stringify({ type: 'issue', message: msg, resolved: false }));
            } catch {
              // ignore
            }
          }
        };
        videoTrack.onunmute = () => {
          setDiagnosticIssue(null);
          const ch = controlChannelRef.current;
          if (ch && ch.readyState === 'open') {
            try {
              ch.send(JSON.stringify({ type: 'issue', message: '', resolved: true }));
            } catch {
              // ignore
            }
          }
        };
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
    drawFrameOnCanvas,
    isNativeMobile,
    platform,
    resetToIdle,
    selectedDeviceId,
    sendNativeFrameOverChannel,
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

  const streamIssue: StreamIssue | null =
    diagnosticIssue ??
    (isLowNetwork
      ? { message: 'Low network — optimizing quality', severity: 'warning' }
      : null);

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
    hasRemoteFrames,
    isLowNetwork,
    streamIssue,
    registerRemoteCanvas,
    registerLocalPreviewCanvas,
    refreshDevices,
    updateDeviceName,
    startShareScreen,
    stopMirroring,
    acceptIncoming,
    declineIncoming,
  };
}
