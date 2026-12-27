package com.bconf.move.tv;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public final class Launch extends Activity {
    private static final String SITE = "https://justdance.bconf.com/";
    private WebView game;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        game = new WebView(this);
        WebSettings settings = game.getSettings();
        settings.setUserAgentString(settings.getUserAgentString() + " AndroidTV MOVE");
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        game.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return request.isForMainFrame() && !request.getUrl().toString().startsWith(SITE);
            }
        });
        setContentView(game);
        game.requestFocus();
        game.loadUrl(SITE);
    }

    @Override public void onBackPressed() {
        // The game knows which modal, track or workout to close. Android owns app exit.
        game.evaluateJavascript(
            "(() => { const home = document.getElementById('home');" +
            " if (!home || (!home.hidden && !document.querySelector('dialog[open]'))) return false;" +
            " return !window.dispatchEvent(new KeyboardEvent('keydown',{key:'BrowserBack',cancelable:true})); })()",
            handled -> {
                if (isFinishing() || isDestroyed() || "true".equals(handled)) return;
                AlertDialog dialog = new AlertDialog.Builder(this)
                    .setTitle("Выйти из игры?")
                    .setMessage("Нажми OK для выхода или «Назад», чтобы остаться.")
                    .setPositiveButton("Выйти", (d,which) -> finishAndRemoveTask())
                    .setNegativeButton("Остаться", null)
                    .show();
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).setFocusableInTouchMode(true);
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).requestFocus();
            });
    }

    @Override protected void onPause() {
        game.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        game.onResume();
    }

    @Override protected void onDestroy() {
        game.destroy();
        super.onDestroy();
    }
}
