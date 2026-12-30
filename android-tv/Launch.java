package com.bconf.move.tv;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;
import android.view.Gravity;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

public final class Launch extends Activity {
    private static final String SITE = "https://justdance.bconf.com/";
    private WebView game;
    private LinearLayout startup;
    private final Startup attempt = new Startup(this::showGame, this::loadFailed);
    private final Runnable timeout = attempt::fail;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        game = new WebView(this);
        game.setFocusable(false);
        FrameLayout screen = new FrameLayout(this);
        screen.addView(game);
        startup = new LinearLayout(this);
        startup.setOrientation(LinearLayout.VERTICAL);
        startup.setGravity(Gravity.CENTER);
        startup.setBackgroundColor(0xff171412);
        TextView title = new TextView(this);
        title.setText("MOVE!");
        title.setGravity(Gravity.CENTER);
        title.setTextSize(42);
        title.setTextColor(0xffd3ff40);
        startup.addView(title);
        startup.addView(new ProgressBar(this));
        screen.addView(startup);
        setContentView(screen);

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
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) attempt.fail();
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
                if (request.isForMainFrame()) attempt.fail();
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (attempt.pending()) view.evaluateJavascript(Startup.CHECK, attempt::checked);
            }
        });
        startup.postDelayed(timeout, 25000);
        game.loadUrl(SITE);
    }

    private void showGame() {
        startup.removeCallbacks(timeout);
        ((FrameLayout) startup.getParent()).removeView(startup);
        game.setFocusableInTouchMode(true);
        game.requestFocus();
    }

    private void loadFailed() {
        startup.removeCallbacks(timeout);
        startup.removeAllViews();
        TextView message = new TextView(this);
        message.setText("Не удалось загрузить игру. Проверь подключение к интернету.");
        message.setTextSize(20);
        message.setGravity(Gravity.CENTER);
        startup.addView(message);
        Button retry = new Button(this);
        retry.setText("Повторить");
        retry.setFocusableInTouchMode(true);
        retry.setOnClickListener(v -> recreate());
        startup.addView(retry);
        retry.requestFocus();
        game.stopLoading();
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
        attempt.cancel();
        startup.removeCallbacks(timeout);
        game.destroy();
        super.onDestroy();
    }
}
