import { Maximize2, Minimize2, Radio, StopCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ActivePeer, MirrorSessionState } from '../types';

interface ActiveMirrorViewProps {
  sessionState: Exclude<MirrorSessionState, 'idle'>;
  activePeer: ActivePeer | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  onStop: () => void;
}

export function ActiveMirrorView({
  sessionState,
  activePeer,
  localStream,
  remoteStream,
  onStop,
}: ActiveMirrorViewProps) {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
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
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const toggleFullscreen = async () => {
    const container = playerContainerRef.current;
    if (!container) return;
    try {
      if (!document.fullscreenElement) {
        await container.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may not be allowed on some iOS WebKit views
    }
  };

  if (sessionState === 'waiting') {
    return (
      <section className="bg-white rounded-[20px] p-6 shadow-[0_4px_24px_rgba(15,23,42,0.05)] text-center">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-50 text-[#3B82F6] flex items-center justify-center mb-4">
          <Radio className="w-7 h-7 animate-pulse" />
        </div>
        <h2 className="text-[19px] font-bold text-slate-900">
          Waiting for Response
        </h2>
        <p className="mt-1.5 text-[14px] text-[#64748B]">
          Waiting for <span className="font-semibold text-slate-800">{activePeer?.name ?? 'device'}</span> to accept your screen share...
        </p>

        <button
          type="button"
          onClick={onStop}
          className="mt-6 w-full min-h-[50px] rounded-2xl bg-[#F5F7FA] text-slate-700 text-[15px] font-semibold hover:bg-slate-200/80 active:scale-[0.99] transition-all"
        >
          Cancel
        </button>
      </section>
    );
  }

  if (sessionState === 'sharing') {
    return (
      <section className="bg-white rounded-[20px] p-6 shadow-[0_4px_24px_rgba(15,23,42,0.05)]">
        <div className="flex flex-col items-center text-center">
          <div className="w-14 h-14 rounded-2xl bg-blue-50 text-[#3B82F6] flex items-center justify-center mb-3">
            <Radio className="w-7 h-7" />
          </div>
          <h2 className="text-[20px] font-bold text-slate-900">
            Sharing Screen...
          </h2>
          <p className="mt-1 text-[14px] text-[#64748B]">
            Mirroring live to{' '}
            <span className="font-semibold text-slate-900">{activePeer?.name ?? 'Connected Device'}</span>
          </p>
        </div>

        {localStream && (
          <div className="mt-5 rounded-2xl overflow-hidden bg-slate-950 aspect-video max-h-56 w-full flex items-center justify-center">
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-contain"
            />
          </div>
        )}

        <button
          type="button"
          onClick={onStop}
          className="mt-6 w-full min-h-[52px] rounded-2xl bg-red-600 hover:bg-red-700 active:scale-[0.99] text-white text-[15px] font-semibold flex items-center justify-center gap-2 shadow-[0_8px_20px_rgba(220,38,38,0.25)] transition-all"
        >
          <StopCircle className="w-5 h-5" />
          <span>Stop Sharing</span>
        </button>
      </section>
    );
  }

  // Receiver full-screen responsive player
  return (
    <div
      ref={playerContainerRef}
      className="fixed inset-0 z-50 bg-slate-950 flex flex-col justify-between"
    >
      {/* Top overlay bar */}
      <div className="flex items-center justify-between gap-4 px-4 py-3 bg-gradient-to-b from-black/80 via-black/45 to-transparent">
        <div className="min-w-0">
          <p className="text-[12px] text-slate-300">Viewing Screen</p>
          <p className="text-[15px] font-semibold text-white truncate">
            {activePeer?.name ?? 'Remote Device'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {typeof document !== 'undefined' && document.fullscreenEnabled && (
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors"
            >
              {isFullscreen ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
            </button>
          )}
          <button
            type="button"
            onClick={onStop}
            className="min-h-[44px] px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[14px] font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <X className="w-4 h-4" />
            <span>Exit</span>
          </button>
        </div>
      </div>

      {/* Main video stage */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center p-2 sm:p-4">
        {remoteStream ? (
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
              className="w-full h-full object-contain rounded-lg"
            />
            {needsManualPlay && (
              <button
                type="button"
                onClick={() => {
                  remoteVideoRef.current
                    ?.play()
                    .then(() => setNeedsManualPlay(false))
                    .catch(() => {});
                }}
                className="absolute px-5 py-3 rounded-2xl bg-[#3B82F6] text-white text-[15px] font-semibold shadow-lg"
              >
                Tap to Play Stream
              </button>
            )}
          </>
        ) : (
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
    </div>
  );
}
