import { AlertTriangle, Maximize2, Radio, StopCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ActivePeer, MirrorSessionState, StreamIssue } from '../types';

interface ActiveMirrorViewProps {
  sessionState: Exclude<MirrorSessionState, 'idle'>;
  activePeer: ActivePeer | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  hasRemoteFrames: boolean;
  streamIssue: StreamIssue | null;
  registerRemoteCanvas: (canvas: HTMLCanvasElement | null) => void;
  registerLocalPreviewCanvas: (canvas: HTMLCanvasElement | null) => void;
  onStop: () => void;
}

export function ActiveMirrorView({
  sessionState,
  activePeer,
  localStream,
  remoteStream,
  hasRemoteFrames,
  streamIssue,
  registerRemoteCanvas,
  registerLocalPreviewCanvas,
  onStop,
}: ActiveMirrorViewProps) {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const hideFsControlTimerRef = useRef<number | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showFsExitButton, setShowFsExitButton] = useState(false);
  const [needsManualPlay, setNeedsManualPlay] = useState(false);

  useEffect(() => {
    if (localVideoRef.current && localStream) {
      localVideoRef.current.srcObject = localStream;
    }
  }, [localStream]);

  useEffect(() => {
    const videoEl = remoteVideoRef.current;
    if (videoEl && remoteStream) {
      videoEl.srcObject = remoteStream;
      videoEl
        .play()
        .then(() => setNeedsManualPlay(false))
        .catch(() => setNeedsManualPlay(true));
    }
  }, [remoteStream]);

  useEffect(() => {
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
        setShowFsExitButton(false);
      } else {
        setIsFullscreen(true);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      if (hideFsControlTimerRef.current !== null) {
        window.clearTimeout(hideFsControlTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (sessionState !== 'receiving') return;
    let wakeLockSentinel: { release: () => Promise<void> } | null = null;
    let cancelled = false;

    const requestWakeLock = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock && !cancelled) {
          wakeLockSentinel = await nav.wakeLock.request('screen');
        }
      } catch {
        // Ignore if unsupported or battery saver denies wake lock
      }
    };

    void requestWakeLock();

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !wakeLockSentinel) {
        void requestWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (wakeLockSentinel) {
        void wakeLockSentinel.release().catch(() => {});
        wakeLockSentinel = null;
      }
    };
  }, [sessionState]);

  const enterFullscreenMode = async () => {
    setIsFullscreen(true);
    setShowFsExitButton(false);

    const container = playerContainerRef.current;
    if (container && document.fullscreenEnabled && !document.fullscreenElement) {
      try {
        await container.requestFullscreen();
      } catch {
        // iOS WKWebView / some mobile browsers still use full-viewport cover cleanly
      }
    }
  };

  const exitFullscreenMode = async () => {
    if (hideFsControlTimerRef.current !== null) {
      window.clearTimeout(hideFsControlTimerRef.current);
      hideFsControlTimerRef.current = null;
    }
    setIsFullscreen(false);
    setShowFsExitButton(false);

    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        // ignore
      }
    }
  };

  const handleFullscreenStageTap = () => {
    if (!isFullscreen) return;
    if (hideFsControlTimerRef.current !== null) {
      window.clearTimeout(hideFsControlTimerRef.current);
      hideFsControlTimerRef.current = null;
    }

    setShowFsExitButton((prev) => {
      const next = !prev;
      if (next) {
        hideFsControlTimerRef.current = window.setTimeout(() => {
          setShowFsExitButton(false);
          hideFsControlTimerRef.current = null;
        }, 4000);
      }
      return next;
    });
  };

  if (sessionState === 'waiting') {
    return (
      <section className="rounded-[26px] bg-[#D8EEFF] p-3.5 shadow-[0_14px_34px_rgba(43,100,246,0.12)] max-w-lg mx-auto w-full">
        <div className="rounded-[20px] bg-white p-6 text-center">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-[#E8F3FF] text-[#2864F5] flex items-center justify-center mb-4">
            <Radio className="w-7 h-7 animate-pulse" />
          </div>
          <h2 className="text-[19px] font-bold text-[#181D38]">
            Waiting for Response
          </h2>
          <p className="mt-1.5 text-[14px] text-[#64748B]">
            Waiting for <span className="font-semibold text-[#181D38]">{activePeer?.name ?? 'device'}</span> to accept your screen share...
          </p>

          <button
            type="button"
            onClick={onStop}
            className="mt-6 w-full min-h-[50px] rounded-2xl bg-[#F4F7FF] text-[#181D38] text-[15px] font-semibold hover:bg-[#E7EEFF] active:scale-[0.99] transition-all"
          >
            Cancel
          </button>
        </div>
      </section>
    );
  }

  if (sessionState === 'sharing') {
    return (
      <section className="rounded-[26px] bg-[#D8EEFF] p-3.5 shadow-[0_14px_34px_rgba(43,100,246,0.12)] max-w-lg mx-auto w-full space-y-2.5">
        {streamIssue && (
          <div
            role="status"
            className={`rounded-2xl border px-3.5 py-2 flex items-center justify-center gap-2 text-[13px] font-semibold ${
              streamIssue.severity === 'error'
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-amber-50 border-amber-200 text-amber-800'
            }`}
          >
            <AlertTriangle
              className={`w-4 h-4 shrink-0 ${
                streamIssue.severity === 'error' ? 'text-red-600' : 'text-amber-600'
              }`}
            />
            <span className="truncate">{streamIssue.message}</span>
          </div>
        )}

        <div className="rounded-[20px] bg-white p-6">
          <div className="flex flex-col items-center text-center">
            <div className="w-14 h-14 rounded-2xl bg-[#E8F3FF] text-[#2864F5] flex items-center justify-center mb-3">
              <Radio className="w-7 h-7" />
            </div>
            <h2 className="text-[20px] font-bold text-[#181D38]">
              Sharing Screen...
            </h2>
            <p className="mt-1 text-[14px] text-[#64748B]">
              Mirroring live to{' '}
              <span className="font-semibold text-[#181D38]">{activePeer?.name ?? 'Connected Device'}</span>
            </p>
          </div>

          <div className="mt-5 rounded-2xl overflow-hidden bg-slate-950 aspect-video max-h-56 w-full flex items-center justify-center">
            {localStream ? (
              <video
                ref={localVideoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-contain"
              />
            ) : (
              <canvas
                ref={registerLocalPreviewCanvas}
                className="w-full h-full object-contain"
              />
            )}
          </div>

          <button
            type="button"
            onClick={onStop}
            className="mt-6 w-full min-h-[52px] rounded-2xl bg-red-600 hover:bg-red-700 active:scale-[0.99] text-white text-[15px] font-semibold flex items-center justify-center gap-2 shadow-[0_8px_20px_rgba(220,38,38,0.25)] transition-all"
          >
            <StopCircle className="w-5 h-5" />
            <span>Stop Sharing</span>
          </button>
        </div>
      </section>
    );
  }

  // Receiver responsive player
  const showCanvas = hasRemoteFrames && !remoteStream;

  return (
    <div
      ref={playerContainerRef}
      onClick={handleFullscreenStageTap}
      className={`fixed inset-0 z-50 flex flex-col justify-between ${
        isFullscreen ? 'bg-black' : 'bg-slate-950'
      }`}
    >
      {/* Top bar (hidden in fullscreen so mirrored screen covers edge-to-edge) */}
      {!isFullscreen && (
        <div className="flex items-center justify-between gap-3 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 bg-gradient-to-b from-black/80 via-black/45 to-transparent">
          <div className="min-w-0">
            <p className="text-[12px] text-slate-300">Viewing Screen</p>
            <p className="text-[15px] font-semibold text-white truncate">
              {activePeer?.name ?? 'Remote Device'}
            </p>
          </div>

          {streamIssue && (
            <div
              role="status"
              className={`shrink-0 max-w-[65%] rounded-xl px-3 py-1.5 flex items-center gap-1.5 text-[12px] font-semibold shadow-sm ${
                streamIssue.severity === 'error'
                  ? 'bg-red-500/95 text-white'
                  : 'bg-amber-500/95 text-slate-950'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{streamIssue.message}</span>
            </div>
          )}
        </div>
      )}

      {/* Live diagnostic notifier when in fullscreen */}
      {isFullscreen && streamIssue && (
        <div
          role="status"
          className={`pointer-events-none absolute top-[max(0.75rem,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-20 max-w-[85vw] rounded-xl px-3 py-1 flex items-center gap-1.5 text-[12px] font-semibold shadow-md ${
            streamIssue.severity === 'error'
              ? 'bg-red-500/95 text-white'
              : 'bg-amber-500/95 text-slate-950'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{streamIssue.message}</span>
        </div>
      )}

      {/* Floating cross button on single tap in fullscreen */}
      {isFullscreen && showFsExitButton && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void exitFullscreenMode();
          }}
          aria-label="Exit fullscreen"
          className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 z-30 w-12 h-12 rounded-full bg-black/70 hover:bg-black/85 active:scale-95 border border-white/25 text-white backdrop-blur-md shadow-xl flex items-center justify-center transition-all"
        >
          <X className="w-6 h-6" strokeWidth={2.5} />
        </button>
      )}

      {/* Main video / frame canvas stage */}
      <div
        className={`relative flex-1 min-h-0 flex items-center justify-center overflow-hidden ${
          isFullscreen ? 'p-0' : 'p-2 sm:p-4'
        }`}
      >
        <canvas
          ref={registerRemoteCanvas}
          className={`w-full h-full ${
            isFullscreen ? 'object-cover' : 'object-contain rounded-lg'
          } ${showCanvas ? 'block' : 'hidden'}`}
        />

        {remoteStream && (
          <>
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              muted
              onLoadedMetadata={() => {
                remoteVideoRef.current
                  ?.play()
                  .then(() => setNeedsManualPlay(false))
                  .catch(() => setNeedsManualPlay(true));
              }}
              className={`w-full h-full ${
                isFullscreen ? 'object-cover' : 'object-contain rounded-lg'
              }`}
            />
            {needsManualPlay && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  remoteVideoRef.current
                    ?.play()
                    .then(() => setNeedsManualPlay(false))
                    .catch(() => {});
                }}
                className="absolute px-5 py-3 rounded-2xl bg-[#2864F5] text-white text-[15px] font-semibold shadow-lg"
              >
                Tap to Play Stream
              </button>
            )}
          </>
        )}

        {!remoteStream && !hasRemoteFrames && (
          <div className="text-center px-6">
            <p className="text-[15px] font-medium text-white">
              Connecting video stream...
            </p>
            <p className="mt-1 text-[13px] text-slate-400">
              Establishing peer-to-peer WebRTC link
            </p>
          </div>
        )}
      </div>

      {/* Bottom control bar (hidden in fullscreen) */}
      {!isFullscreen && (
        <div className="flex items-center justify-end gap-2.5 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-black/85 via-black/45 to-transparent">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void enterFullscreenMode();
            }}
            aria-label="Enter fullscreen"
            className="min-h-[46px] px-4 rounded-xl bg-white/15 hover:bg-white/25 text-white text-[14px] font-semibold flex items-center gap-2 transition-colors whitespace-nowrap"
          >
            <Maximize2 className="w-4 h-4" />
            <span>Fullscreen</span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onStop();
            }}
            className="min-h-[46px] px-5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[14px] font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <X className="w-4 h-4" />
            <span>Exit</span>
          </button>
        </div>
      )}
    </div>
  );
}
