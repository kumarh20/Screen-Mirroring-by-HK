package com.hk.screenmirror;

import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ScreenMirrorPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (!hasFocus) {
            keepWebViewActiveIfMirroring();
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        keepWebViewActiveIfMirroring();
    }

    @Override
    public void onStop() {
        super.onStop();
        keepWebViewActiveIfMirroring();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (!ScreenMirrorService.isCapturing() && bridge != null) {
            WebView webView = bridge.getWebView();
            if (webView != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_BOUND, true);
            }
        }
    }

    private void keepWebViewActiveIfMirroring() {
        if (ScreenMirrorService.isCapturing() && bridge != null) {
            WebView webView = bridge.getWebView();
            if (webView != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
                }
                webView.onResume();
                webView.resumeTimers();
            }
        }
    }
}
