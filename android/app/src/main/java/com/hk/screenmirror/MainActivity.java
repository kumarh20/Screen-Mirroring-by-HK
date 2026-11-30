package com.hk.screenmirror;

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
    public void onPause() {
        super.onPause();
        keepWebViewActiveIfMirroring();
    }

    @Override
    public void onStop() {
        super.onStop();
        keepWebViewActiveIfMirroring();
    }

    private void keepWebViewActiveIfMirroring() {
        if (ScreenMirrorService.isCapturing() && bridge != null) {
            WebView webView = bridge.getWebView();
            if (webView != null) {
                webView.onResume();
                webView.resumeTimers();
            }
        }
    }
}
