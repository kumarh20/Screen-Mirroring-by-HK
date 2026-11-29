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

interface ScreenMirrorNativePlugin {
  startCapture: () => Promise<StartCaptureResult>;
  stopCapture: () => Promise<void>;
  addListener: ((
    eventName: 'captureStopped',
    listenerFunc: () => void
  ) => Promise<PluginListenerHandle>) &
    ((
      eventName: 'screenFrame',
      listenerFunc: (data: ScreenFrameEvent) => void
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

export function isNativeAndroidApp(): boolean {
  return isNativeMobileApp();
}

export async function startNativeAndroidScreenCapture(
  onSystemStopped: () => void
): Promise<{ stream: MediaStream; stopNative: () => Promise<void> }> {
  const result = await ScreenMirror.startCapture();
  const { width, height, mode, port } = result;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  // Mount invisibly in DOM so Chromium WebView keeps canvas.captureStream() active
  canvas.style.position = 'fixed';
  canvas.style.left = '-9999px';
  canvas.style.top = '-9999px';
  canvas.style.width = '2px';
  canvas.style.height = '2px';
  canvas.style.opacity = '0.01';
  canvas.style.pointerEvents = 'none';
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    await ScreenMirror.stopCapture().catch(() => {});
    throw new Error('Unable to initialize canvas stream for screen capture.');
  }

  // Paint initial frame so captureStream emits an active video track immediately
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, height);

  const frameBufferCanvas = document.createElement('canvas');
  frameBufferCanvas.width = width;
  frameBufferCanvas.height = height;
  const bufferCtx = frameBufferCanvas.getContext('2d');

  let hasReceivedFrame = false;
  let stopped = false;
  let ws: WebSocket | null = null;
  let stopListenerHandle: PluginListenerHandle | null = null;
  let frameListenerHandle: PluginListenerHandle | null = null;
  let keepAliveTimer: number | null = null;
  let rafId: number | null = null;
  let decoding = false;

  const stopNative = async () => {
    if (stopped) return;
    stopped = true;

    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (keepAliveTimer !== null) {
      window.clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }

    if (frameListenerHandle) {
      await frameListenerHandle.remove().catch(() => {});
      frameListenerHandle = null;
    }

    if (stopListenerHandle) {
      await stopListenerHandle.remove().catch(() => {});
      stopListenerHandle = null;
    }

    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
      ws = null;
    }

    canvas.remove();
    await ScreenMirror.stopCapture().catch(() => {});
  };

  let pulseToggle = false;
  const drawPulsePixel = () => {
    pulseToggle = !pulseToggle;
    ctx.fillStyle = pulseToggle ? 'rgba(15,23,42,0.02)' : 'rgba(15,23,42,0.03)';
    ctx.fillRect(0, 0, 1, 1);
  };

  const drawDataUrlOrBlob = async (source: Blob | string) => {
    if (stopped || decoding) return;
    decoding = true;
    try {
      if (source instanceof Blob && typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(source);
        if (!stopped) {
          ctx.drawImage(bitmap, 0, 0, width, height);
          bufferCtx?.drawImage(bitmap, 0, 0, width, height);
          drawPulsePixel();
          hasReceivedFrame = true;
        }
        bitmap.close();
      } else {
        const url = source instanceof Blob ? URL.createObjectURL(source) : source;
        await new Promise<void>((resolve) => {
          const img = new Image();
          img.onload = () => {
            if (!stopped) {
              ctx.drawImage(img, 0, 0, width, height);
              bufferCtx?.drawImage(img, 0, 0, width, height);
              drawPulsePixel();
              hasReceivedFrame = true;
            }
            if (source instanceof Blob) URL.revokeObjectURL(url);
            resolve();
          };
          img.onerror = () => {
            if (source instanceof Blob) URL.revokeObjectURL(url);
            resolve();
          };
          img.src = url;
        });
      }
    } catch {
      // skip transient decode failure
    } finally {
      decoding = false;
    }
  };

  stopListenerHandle = await ScreenMirror.addListener('captureStopped', () => {
    if (!stopped) {
      void stopNative();
      onSystemStopped();
    }
  });

  if (mode === 'events' || !port) {
    frameListenerHandle = await ScreenMirror.addListener('screenFrame', (evt) => {
      if (stopped || !evt?.frame) return;
      void drawDataUrlOrBlob(`data:image/jpeg;base64,${evt.frame}`);
    });
  } else {
    ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.binaryType = 'arraybuffer';

    ws.onmessage = (event) => {
      if (stopped || !(event.data instanceof ArrayBuffer)) return;
      void drawDataUrlOrBlob(new Blob([event.data], { type: 'image/jpeg' }));
    };

    ws.onerror = () => {
      if (!stopped) {
        void stopNative();
        onSystemStopped();
      }
    };
  }

  let lastTick = 0;

  const tickCanvas = (now: number) => {
    if (stopped) return;
    if (now - lastTick >= 150) {
      lastTick = now;
      if (hasReceivedFrame && bufferCtx) {
        ctx.drawImage(frameBufferCanvas, 0, 0);
      } else {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, width, height);
      }
      drawPulsePixel();
    }
    rafId = window.requestAnimationFrame(tickCanvas);
  };
  rafId = window.requestAnimationFrame(tickCanvas);

  keepAliveTimer = window.setInterval(() => {
    if (stopped || !bufferCtx) return;
    if (hasReceivedFrame) {
      ctx.drawImage(frameBufferCanvas, 0, 0);
    }
    drawPulsePixel();
  }, 250);

  if (typeof canvas.captureStream !== 'function') {
    if (rafId !== null) window.cancelAnimationFrame(rafId);
    await stopNative();
    throw new Error('This iOS version does not support canvas.captureStream for WebRTC.');
  }

  const stream = canvas.captureStream(15);
  const [videoTrack] = stream.getVideoTracks();
  if (videoTrack) {
    const origStop = videoTrack.stop.bind(videoTrack);
    videoTrack.stop = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      origStop();
      void stopNative();
    };
  }

  return { stream, stopNative };
}
