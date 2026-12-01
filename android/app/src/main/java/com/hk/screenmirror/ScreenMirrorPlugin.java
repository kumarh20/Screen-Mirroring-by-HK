package com.hk.screenmirror;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Build;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "ScreenMirror")
public class ScreenMirrorPlugin extends Plugin {

    @PluginMethod
    public void startCapture(PluginCall call) {
        MediaProjectionManager mpm = (MediaProjectionManager)
            getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);

        if (mpm == null) {
            call.reject("Screen capture (MediaProjection) is not supported on this device.");
            return;
        }

        Intent captureIntent = mpm.createScreenCaptureIntent();
        startActivityForResult(call, captureIntent, "onScreenCaptureResult");
    }

    @ActivityCallback
    private void onScreenCaptureResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }

        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("Screen capture permission was denied or cancelled.");
            return;
        }

        final AtomicBoolean settled = new AtomicBoolean(false);
        ScreenMirrorService.setServiceListener(new ScreenMirrorService.ServiceListener() {
            @Override
            public void onCaptureStarted(int width, int height) {
                if (!settled.compareAndSet(false, true)) return;
                JSObject payload = new JSObject();
                payload.put("mode", "events");
                payload.put("width", width);
                payload.put("height", height);
                call.resolve(payload);
            }

            @Override
            public void onFrame(String base64Jpeg, int width, int height) {
                JSObject frameData = new JSObject();
                frameData.put("frame", base64Jpeg);
                frameData.put("width", width);
                frameData.put("height", height);
                notifyListeners("screenFrame", frameData);
            }

            @Override
            public void onCaptureIssue(String message, boolean resolved) {
                JSObject issueData = new JSObject();
                issueData.put("message", message);
                issueData.put("resolved", resolved);
                notifyListeners("captureIssue", issueData);
            }

            @Override
            public void onCaptureError(String message) {
                if (!settled.compareAndSet(false, true)) return;
                call.reject(message);
            }

            @Override
            public void onCaptureStopped() {
                notifyListeners("captureStopped", new JSObject());
            }
        });

        Intent serviceIntent = new Intent(getContext(), ScreenMirrorService.class);
        serviceIntent.setAction(ScreenMirrorService.ACTION_START);
        serviceIntent.putExtra(ScreenMirrorService.EXTRA_RESULT_CODE, result.getResultCode());
        serviceIntent.putExtra(ScreenMirrorService.EXTRA_RESULT_DATA, result.getData());

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(serviceIntent);
        } else {
            getContext().startService(serviceIntent);
        }
    }

    @PluginMethod
    public void setQuality(PluginCall call) {
        int maxDim = call.getInt("maxDim", 1920);
        int quality = call.getInt("quality", 88);
        int intervalMs = call.getInt("intervalMs", 34);
        ScreenMirrorService.setQuality(maxDim, quality, (long) intervalMs);
        call.resolve();
    }

    @PluginMethod
    public void stopCapture(PluginCall call) {
        ScreenMirrorService.setServiceListener(null);
        Intent stopIntent = new Intent(getContext(), ScreenMirrorService.class);
        stopIntent.setAction(ScreenMirrorService.ACTION_STOP);
        try {
            getContext().startService(stopIntent);
        } catch (Exception ignored) {
            try {
                getContext().stopService(stopIntent);
            } catch (Exception ignored2) {
            }
        }
        call.resolve();
    }
}
