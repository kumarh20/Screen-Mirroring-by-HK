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

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;

public class ScreenMirrorService extends Service {

    public static final String ACTION_START = "com.hk.screenmirror.ACTION_START";
    public static final String ACTION_STOP = "com.hk.screenmirror.ACTION_STOP";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_RESULT_DATA = "resultData";

    private static final String CHANNEL_ID = "screen_mirror_capture";
    private static final int NOTIFICATION_ID = 4001;

    public interface ServiceListener {
        void onCaptureStarted(int width, int height);
        void onFrame(String base64Jpeg, int width, int height);
        void onCaptureError(String message);
        void onCaptureStopped();
    }

    private static volatile ServiceListener serviceListener;

    public static void setServiceListener(@Nullable ServiceListener listener) {
        serviceListener = listener;
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean running = new AtomicBoolean(false);

    private HandlerThread captureThread;
    private Handler captureHandler;
    private MediaProjection mediaProjection;
    private MediaProjection.Callback projectionCallback;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;

    private int captureWidth = 540;
    private int captureHeight = 960;
    private long lastFrameMs = 0L;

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

        WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        if (wm != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowMetrics metrics = wm.getMaximumWindowMetrics();
                Rect bounds = metrics.getBounds();
                rawW = Math.max(2, bounds.width());
                rawH = Math.max(2, bounds.height());
            } else {
                DisplayMetrics dm = new DisplayMetrics();
                wm.getDefaultDisplay().getRealMetrics(dm);
                rawW = Math.max(2, dm.widthPixels);
                rawH = Math.max(2, dm.heightPixels);
            }
        }

        int maxDim = 720;
        float scale = 1.0f;
        int largest = Math.max(rawW, rawH);
        if (largest > maxDim) {
            scale = (float) maxDim / (float) largest;
        }

        captureWidth = Math.max(2, ((int) (rawW * scale)) & ~1);
        captureHeight = Math.max(2, ((int) (rawH * scale)) & ~1);
    }

    private void startCapturePipeline(int resultCode, Intent resultData) {
        stopCaptureResourcesOnly();
        running.set(true);

        try {
            computeCaptureDimensions();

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
                    if (now - lastFrameMs < 65L) {
                        return;
                    }
                    lastFrameMs = now;

                    String base64Jpeg = encodeImageToBase64Jpeg(image);
                    if (base64Jpeg != null) {
                        ServiceListener listener = serviceListener;
                        if (listener != null) {
                            listener.onFrame(base64Jpeg, captureWidth, captureHeight);
                        }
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
                getResources().getDisplayMetrics().densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader.getSurface(),
                null,
                captureHandler
            );

            ServiceListener listener = serviceListener;
            if (listener != null) {
                mainHandler.post(() -> listener.onCaptureStarted(captureWidth, captureHeight));
            }
        } catch (Exception e) {
            notifyError("Unable to start screen capture service: " + e.getMessage());
            stopSelfAndCleanup(false);
        }
    }

    @Nullable
    private String encodeImageToBase64Jpeg(Image image) {
        Image.Plane[] planes = image.getPlanes();
        if (planes == null || planes.length == 0) return null;

        int imgWidth = image.getWidth();
        int imgHeight = image.getHeight();
        ByteBuffer buffer = planes[0].getBuffer();
        buffer.rewind();

        int pixelStride = planes[0].getPixelStride();
        int rowStride = planes[0].getRowStride();
        if (pixelStride <= 0) return null;

        int rowPadding = Math.max(0, rowStride - pixelStride * imgWidth);
        int bitmapWidth = imgWidth + (rowPadding / pixelStride);

        Bitmap rawBitmap = Bitmap.createBitmap(
            bitmapWidth,
            imgHeight,
            Bitmap.Config.ARGB_8888
        );
        rawBitmap.copyPixelsFromBuffer(buffer);

        Bitmap cropped = (bitmapWidth == imgWidth)
            ? rawBitmap
            : Bitmap.createBitmap(rawBitmap, 0, 0, imgWidth, imgHeight);
        if (cropped != rawBitmap) {
            rawBitmap.recycle();
        }

        ByteArrayOutputStream baos = new ByteArrayOutputStream(24576);
        cropped.compress(Bitmap.CompressFormat.JPEG, 58, baos);
        cropped.recycle();
        return Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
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
