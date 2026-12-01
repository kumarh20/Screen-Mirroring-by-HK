import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

interface StartCaptureResult {
  mode?: 'events' | 'ws';
  port?: number;
  width: number;
  height: number;
}

interface ScreenFrameEvent {
  frame: string;
  width: number;
  height: number;
}

export interface CaptureQualityOptions {
  maxDim: number;
  quality: number;
  intervalMs: number;
}

export interface CaptureIssueEvent {
  message: string;
  resolved?: boolean;
}

interface ScreenMirrorNativePlugin {
  startCapture: () => Promise<StartCaptureResult>;
  setQuality: (options: CaptureQualityOptions) => Promise<void>;
  stopCapture: () => Promise<void>;
  addListener: ((
    eventName: 'captureStopped',
    listenerFunc: () => void
  ) => Promise<PluginListenerHandle>) &
    ((
      eventName: 'screenFrame',
      listenerFunc: (data: ScreenFrameEvent) => void
    ) => Promise<PluginListenerHandle>) &
    ((
      eventName: 'captureIssue',
      listenerFunc: (data: CaptureIssueEvent) => void
    ) => Promise<PluginListenerHandle>);
}

const ScreenMirror = registerPlugin<ScreenMirrorNativePlugin>('ScreenMirror');

export function isNativeMobileApp(): boolean {
  try {
    const platform = Capacitor.getPlatform();
    return Capacitor.isNativePlatform() && (platform === 'android' || platform === 'ios');
  } catch {
    return false;
  }
}

export async function setNativeCaptureQuality(options: CaptureQualityOptions): Promise<void> {
  if (!isNativeMobileApp()) return;
  try {
    await ScreenMirror.setQuality(options);
  } catch {
    // ignore if plugin hasn't started or method unavailable
  }
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function startSilentWebAudioKeepAlive(): () => void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return () => {};

    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    osc.frequency.value = 200;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    let closed = false;
    const resumeIfNeeded = () => {
      if (!closed && ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
    };
    ctx.onstatechange = resumeIfNeeded;
    resumeIfNeeded();

    return () => {
      closed = true;
      ctx.onstatechange = null;
      try {
        osc.stop();
        osc.disconnect();
        gain.disconnect();
        void ctx.close();
      } catch {
        // ignore cleanup error
      }
    };
  } catch {
    return () => {};
  }
}

export interface NativeDirectFrameSession {
  width: number;
  height: number;
  stopNative: () => Promise<void>;
}

export async function startNativeDirectFrameStream(
  onFrame: (jpegBytes: Uint8Array, base64: string, width: number, height: number) => void,
  onSystemStopped: () => void,
  onCaptureIssue?: (issue: CaptureIssueEvent) => void
): Promise<NativeDirectFrameSession> {
  const stopWebAudio = startSilentWebAudioKeepAlive();

  let result: StartCaptureResult;
  try {
    result = await ScreenMirror.startCapture();
  } catch (err) {
    stopWebAudio();
    throw err;
  }

  let stopped = false;
  let stopListenerHandle: PluginListenerHandle | null = null;
  let frameListenerHandle: PluginListenerHandle | null = null;
  let issueListenerHandle: PluginListenerHandle | null = null;

  const stopNative = async () => {
    if (stopped) return;
    stopped = true;
    stopWebAudio();

    if (frameListenerHandle) {
      await frameListenerHandle.remove().catch(() => {});
      frameListenerHandle = null;
    }

    if (issueListenerHandle) {
      await issueListenerHandle.remove().catch(() => {});
      issueListenerHandle = null;
    }

    if (stopListenerHandle) {
      await stopListenerHandle.remove().catch(() => {});
      stopListenerHandle = null;
    }

    await ScreenMirror.stopCapture().catch(() => {});
  };

  stopListenerHandle = await ScreenMirror.addListener('captureStopped', () => {
    if (!stopped) {
      void stopNative();
      onSystemStopped();
    }
  });

  issueListenerHandle = await ScreenMirror.addListener('captureIssue', (evt) => {
    if (!stopped && evt && onCaptureIssue) {
      onCaptureIssue(evt);
    }
  });

  frameListenerHandle = await ScreenMirror.addListener('screenFrame', (evt) => {
    if (stopped || !evt?.frame) return;
    try {
      const bytes = base64ToUint8Array(evt.frame);
      onFrame(bytes, evt.frame, evt.width || result.width, evt.height || result.height);
    } catch {
      // skip malformed frame
    }
  });

  return {
    width: result.width,
    height: result.height,
    stopNative,
  };
}
