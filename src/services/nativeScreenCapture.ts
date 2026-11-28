import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

interface StartCaptureResult {
  port: number;
  width: number;
  height: number;
}

interface ScreenMirrorNativePlugin {
  startCapture: () => Promise<StartCaptureResult>;
  stopCapture: () => Promise<void>;
  addListener: (
    eventName: 'captureStopped',
    listenerFunc: () => void
  ) => Promise<PluginListenerHandle>;
}

const ScreenMirror = registerPlugin<ScreenMirrorNativePlugin>('ScreenMirror');

export function isNativeAndroidApp(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export async function startNativeAndroidScreenCapture(
  onSystemStopped: () => void
): Promise<{ stream: MediaStream; stopNative: () => Promise<void> }> {
  const { port, width, height } = await ScreenMirror.startCapture();

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  if (!ctx) {
    await ScreenMirror.stopCapture().catch(() => {});
    throw new Error('Unable to initialize canvas stream for screen capture.');
  }

  // Paint initial frame so captureStream emits an active video track immediately
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, height);

  // Offscreen copy canvas keeps WebRTC encoder fed cleanly even on static screens
  const frameBufferCanvas = document.createElement('canvas');
  frameBufferCanvas.width = width;
  frameBufferCanvas.height = height;
  const bufferCtx = frameBufferCanvas.getContext('2d');

  let hasReceivedFrame = false;
  let stopped = false;
  let ws: WebSocket | null = null;
  let listenerHandle: PluginListenerHandle | null = null;
  let keepAliveTimer: number | null = null;
  let decoding = false;

  const stopNative = async () => {
    if (stopped) return;
    stopped = true;

    if (keepAliveTimer !== null) {
      window.clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }

    if (listenerHandle) {
      await listenerHandle.remove().catch(() => {});
      listenerHandle = null;
    }

    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
      ws = null;
    }

    await ScreenMirror.stopCapture().catch(() => {});
  };

  listenerHandle = await ScreenMirror.addListener('captureStopped', () => {
    if (!stopped) {
      void stopNative();
      onSystemStopped();
    }
  });

  ws = new WebSocket(`ws://127.0.0.1:${port}`);
  ws.binaryType = 'arraybuffer';

  ws.onmessage = async (event) => {
    if (stopped || decoding) return;
    if (!(event.data instanceof ArrayBuffer)) return;

    decoding = true;
    try {
      const blob = new Blob([event.data], { type: 'image/jpeg' });
      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(blob);
        if (!stopped) {
          ctx.drawImage(bitmap, 0, 0, width, height);
          bufferCtx?.drawImage(bitmap, 0, 0, width, height);
          hasReceivedFrame = true;
        }
        bitmap.close();
      } else {
        const url = URL.createObjectURL(blob);
        await new Promise<void>((resolve) => {
          const img = new Image();
          img.onload = () => {
            if (!stopped) {
              ctx.drawImage(img, 0, 0, width, height);
              bufferCtx?.drawImage(img, 0, 0, width, height);
              hasReceivedFrame = true;
            }
            URL.revokeObjectURL(url);
            resolve();
          };
          img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve();
          };
          img.src = url;
        });
      }
    } catch {
      // skip malformed frame
    } finally {
      decoding = false;
    }
  };

  ws.onerror = () => {
    if (!stopped) {
      void stopNative();
      onSystemStopped();
    }
  };

  keepAliveTimer = window.setInterval(() => {
    if (stopped || !hasReceivedFrame || !bufferCtx) return;
    ctx.drawImage(frameBufferCanvas, 0, 0);
  }, 350);

  const stream = canvas.captureStream(20);
  const [videoTrack] = stream.getVideoTracks();
  if (videoTrack) {
    const origStop = videoTrack.stop.bind(videoTrack);
    videoTrack.stop = () => {
      origStop();
      void stopNative();
    };
  }

  return { stream, stopNative };
}
