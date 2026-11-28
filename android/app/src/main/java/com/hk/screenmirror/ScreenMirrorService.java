package com.hk.screenmirror;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import android.view.WindowMetrics;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.IntentCompat;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.atomic.AtomicBoolean;

public class ScreenMirrorService extends Service {

    public static final String ACTION_START = "com.hk.screenmirror.ACTION_START";
    public static final String ACTION_STOP = "com.hk.screenmirror.ACTION_STOP";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_RESULT_DATA = "resultData";

    private static final String CHANNEL_ID = "screen_mirror_capture";
    private static final int NOTIFICATION_ID = 4001;
    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    public interface ServiceListener {
        void onCaptureStarted(int port, int width, int height);
        void onCaptureError(String message);
        void onCaptureStopped();
    }

    private static volatile ServiceListener serviceListener;

    public static void setServiceListener(@Nullable ServiceListener listener) {
        serviceListener = listener;
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final Object wsLock = new Object();

    private HandlerThread captureThread;
    private Handler captureHandler;
    private MediaProjection mediaProjection;
    private MediaProjection.Callback projectionCallback;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;

    private ServerSocket serverSocket;
    private Thread serverThread;
    private Socket clientSocket;
    private OutputStream clientOut;

    private int captureWidth = 720;
    private int captureHeight = 1280;
    private long lastFrameMs = 0L;
    private volatile byte[] lastJpegBytes = null;
    private volatile boolean isSendingFrame = false;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelfAndCleanup(false);
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            stopSelfAndCleanup(true);
            return START_NOT_STICKY;
        }

        if (ACTION_START.equals(action)) {
            int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED);
            Intent resultData = IntentCompat.getParcelableExtra(intent, EXTRA_RESULT_DATA, Intent.class);

            if (resultCode != Activity.RESULT_OK || resultData == null) {
                notifyError("Screen capture permission data missing.");
                stopSelf();
                return START_NOT_STICKY;
            }

            // Must enter foreground with mediaProjection type BEFORE getMediaProjection on Android 14+
            startForegroundWithNotification();
            startCapturePipeline(resultCode, resultData);
        }

        return START_NOT_STICKY;
    }

    private void startForegroundWithNotification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Screen Mirroring",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Active while sharing your screen");
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }

        Intent openAppIntent = new Intent(this, MainActivity.class);
        openAppIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPendingIntent = PendingIntent.getActivity(
            this,
            0,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent stopIntent = new Intent(this, ScreenMirrorService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPendingIntent = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Screen Mirror by HK")
            .setContentText("Sharing your screen live")
            .setSmallIcon(android.R.drawable.presence_video_online)
            .setOngoing(true)
            .setContentIntent(openPendingIntent)
            .addAction(android.R.drawable.ic_media_pause, "Stop Sharing", stopPendingIntent)
            .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void computeCaptureDimensions() {
        int rawW = 1080;
        int rawH = 1920;
        int density = DisplayMetrics.DENSITY_DEFAULT;

        WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        if (wm != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowMetrics metrics = wm.getMaximumWindowMetrics();
                Rect bounds = metrics.getBounds();
                rawW = Math.max(1, bounds.width());
                rawH = Math.max(1, bounds.height());
                density = getResources().getDisplayMetrics().densityDpi;
            } else {
                DisplayMetrics dm = new DisplayMetrics();
                wm.getDefaultDisplay().getRealMetrics(dm);
                rawW = Math.max(1, dm.widthPixels);
                rawH = Math.max(1, dm.heightPixels);
                density = dm.densityDpi;
            }
        }

        int maxDim = 960;
        float scale = 1.0f;
        int largest = Math.max(rawW, rawH);
        if (largest > maxDim) {
            scale = (float) maxDim / (float) largest;
        }

        captureWidth = Math.max(2, ((int) (rawW * scale)) & ~1);
        captureHeight = Math.max(2, ((int) (rawH * scale)) & ~1);
    }

    private int getScreenDensityDpi() {
        return getResources().getDisplayMetrics().densityDpi;
    }

    private void startCapturePipeline(int resultCode, Intent resultData) {
        stopCaptureResourcesOnly();
        running.set(true);

        try {
            serverSocket = new ServerSocket(0, 4, InetAddress.getLoopbackAddress());
            int boundPort = serverSocket.getLocalPort();

            computeCaptureDimensions();
            startWebSocketServerThread();

            captureThread = new HandlerThread("ScreenCaptureThread");
            captureThread.start();
            captureHandler = new Handler(captureThread.getLooper());

            MediaProjectionManager mpm =
                (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (mpm == null) {
                notifyError("MediaProjectionManager unavailable.");
                stopSelfAndCleanup(false);
                return;
            }

            mediaProjection = mpm.getMediaProjection(resultCode, resultData);
            if (mediaProjection == null) {
                notifyError("Failed to obtain MediaProjection session.");
                stopSelfAndCleanup(false);
                return;
            }

            projectionCallback = new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    stopSelfAndCleanup(true);
                }
            };
            mediaProjection.registerCallback(projectionCallback, captureHandler);

            imageReader = ImageReader.newInstance(
                captureWidth,
                captureHeight,
                PixelFormat.RGBA_8888,
                2
            );

            imageReader.setOnImageAvailableListener(reader -> {
                if (!running.get()) return;
                Image image = null;
                try {
                    image = reader.acquireLatestImage();
                    if (image == null) return;

                    long now = System.currentTimeMillis();
                    if (now - lastFrameMs < 45L || isSendingFrame) {
                        return;
                    }
                    lastFrameMs = now;

                    byte[] jpeg = encodeImageToJpeg(image);
                    if (jpeg != null) {
                        lastJpegBytes = jpeg;
                        sendFrameAsync(jpeg);
                    }
                } catch (Exception ignored) {
                } finally {
                    if (image != null) {
                        image.close();
                    }
                }
            }, captureHandler);

            virtualDisplay = mediaProjection.createVirtualDisplay(
                "ScreenMirrorByHK",
                captureWidth,
                captureHeight,
                getScreenDensityDpi(),
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader.getSurface(),
                null,
                captureHandler
            );

            ServiceListener listener = serviceListener;
            if (listener != null) {
                mainHandler.post(() -> listener.onCaptureStarted(boundPort, captureWidth, captureHeight));
            }
        } catch (Exception e) {
            notifyError("Unable to start screen capture service: " + e.getMessage());
            stopSelfAndCleanup(false);
        }
    }

    @Nullable
    private byte[] encodeImageToJpeg(Image image) {
        Image.Plane[] planes = image.getPlanes();
        if (planes == null || planes.length == 0) return null;

        ByteBuffer buffer = planes[0].getBuffer();
        int pixelStride = planes[0].getPixelStride();
        int rowStride = planes[0].getRowStride();
        int rowPadding = rowStride - pixelStride * captureWidth;

        Bitmap rawBitmap = Bitmap.createBitmap(
            captureWidth + rowPadding / pixelStride,
            captureHeight,
            Bitmap.Config.ARGB_8888
        );
        rawBitmap.copyPixelsFromBuffer(buffer);

        Bitmap cropped = Bitmap.createBitmap(rawBitmap, 0, 0, captureWidth, captureHeight);
        if (cropped != rawBitmap) {
            rawBitmap.recycle();
        }

        ByteArrayOutputStream baos = new ByteArrayOutputStream(32768);
        cropped.compress(Bitmap.CompressFormat.JPEG, 68, baos);
        cropped.recycle();
        return baos.toByteArray();
    }

    private void startWebSocketServerThread() {
        serverThread = new Thread(() -> {
            while (running.get() && serverSocket != null && !serverSocket.isClosed()) {
                try {
                    Socket accepted = serverSocket.accept();
                    accepted.setTcpNoDelay(true);
                    handleWebSocketClient(accepted);
                } catch (IOException ignored) {
                    if (!running.get()) break;
                }
            }
        }, "ScreenMirrorWsServer");
        serverThread.start();
    }

    private void handleWebSocketClient(Socket socket) {
        try {
            InputStream in = socket.getInputStream();
            BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
            String line;
            String wsKey = null;

            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                int colonIdx = line.indexOf(':');
                if (colonIdx > 0) {
                    String header = line.substring(0, colonIdx).trim();
                    if ("Sec-WebSocket-Key".equalsIgnoreCase(header)) {
                        wsKey = line.substring(colonIdx + 1).trim();
                    }
                }
            }

            if (wsKey == null) {
                socket.close();
                return;
            }

            MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
            byte[] digest = sha1.digest((wsKey + WS_GUID).getBytes(StandardCharsets.UTF_8));
            String acceptKey = Base64.encodeToString(digest, Base64.NO_WRAP);

            OutputStream out = socket.getOutputStream();
            String handshake =
                "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: " + acceptKey + "\r\n\r\n";
            out.write(handshake.getBytes(StandardCharsets.UTF_8));
            out.flush();

            synchronized (wsLock) {
                closeClientSocketLocked();
                clientSocket = socket;
                clientOut = out;
            }

            byte[] initialFrame = lastJpegBytes;
            if (initialFrame != null) {
                sendBinaryFrame(initialFrame);
            }

            // Keep reading until client closes or disconnects
            byte[] buf = new byte[1024];
            while (running.get() && in.read(buf) != -1) {
                // ignore incoming control payloads
            }
        } catch (Exception ignored) {
        } finally {
            synchronized (wsLock) {
                if (clientSocket == socket) {
                    closeClientSocketLocked();
                }
            }
        }
    }

    private void sendFrameAsync(byte[] jpegBytes) {
        isSendingFrame = true;
        try {
            sendBinaryFrame(jpegBytes);
        } finally {
            isSendingFrame = false;
        }
    }

    private void sendBinaryFrame(byte[] data) {
        synchronized (wsLock) {
            if (clientOut == null || clientSocket == null || clientSocket.isClosed()) {
                return;
            }
            try {
                int len = data.length;
                if (len <= 125) {
                    clientOut.write(0x82);
                    clientOut.write(len);
                } else if (len <= 65535) {
                    clientOut.write(0x82);
                    clientOut.write(126);
                    clientOut.write((len >> 8) & 0xFF);
                    clientOut.write(len & 0xFF);
                } else {
                    long longLen = len & 0xFFFFFFFFL;
                    clientOut.write(0x82);
                    clientOut.write(127);
                    for (int i = 7; i >= 0; i--) {
                        clientOut.write((int) ((longLen >>> (8 * i)) & 0xFF));
                    }
                }
                clientOut.write(data);
                clientOut.flush();
            } catch (IOException e) {
                closeClientSocketLocked();
            }
        }
    }

    private void closeClientSocketLocked() {
        if (clientOut != null) {
            try {
                clientOut.close();
            } catch (IOException ignored) {
            }
            clientOut = null;
        }
        if (clientSocket != null) {
            try {
                clientSocket.close();
            } catch (IOException ignored) {
            }
            clientSocket = null;
        }
    }

    private void stopCaptureResourcesOnly() {
        running.set(false);

        if (virtualDisplay != null) {
            virtualDisplay.release();
            virtualDisplay = null;
        }
        if (imageReader != null) {
            imageReader.setOnImageAvailableListener(null, null);
            imageReader.close();
            imageReader = null;
        }
        if (mediaProjection != null) {
            if (projectionCallback != null) {
                try {
                    mediaProjection.unregisterCallback(projectionCallback);
                } catch (Exception ignored) {
                }
                projectionCallback = null;
            }
            try {
                mediaProjection.stop();
            } catch (Exception ignored) {
            }
            mediaProjection = null;
        }
        if (captureThread != null) {
            captureThread.quitSafely();
            captureThread = null;
            captureHandler = null;
        }
        synchronized (wsLock) {
            closeClientSocketLocked();
        }
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {
            }
            serverSocket = null;
        }
        lastJpegBytes = null;
    }

    private void stopSelfAndCleanup(boolean notifyStopped) {
        stopCaptureResourcesOnly();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();

        if (notifyStopped) {
            ServiceListener listener = serviceListener;
            if (listener != null) {
                mainHandler.post(listener::onCaptureStopped);
            }
        }
    }

    private void notifyError(String message) {
        ServiceListener listener = serviceListener;
        if (listener != null) {
            mainHandler.post(() -> listener.onCaptureError(message));
        }
    }

    @Override
    public void onDestroy() {
        stopCaptureResourcesOnly();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
