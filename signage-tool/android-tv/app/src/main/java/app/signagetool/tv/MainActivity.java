package app.signagetool.tv;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.util.Calendar;

/**
 * The signage page, full screen, all day: the screen stays on, a lost server or network is retried, the page is
 * reloaded once a night (long-running pages grow), and a crashed page is rebuilt. BACK twice (or MENU) opens setup.
 */
public class MainActivity extends Activity {
    private static final long RETRY_MS = 15_000, CHECK_MS = 10 * 60_000, NIGHTLY_AFTER_MS = 20 * 3600_000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private WebView web;
    private TextView message;
    private String url;
    private boolean failed;
    private long loadedAt, backAt;

    private final Runnable retry = this::load;
    private final Runnable check = new Runnable() {
        @Override public void run() {
            // nightly fresh start, between 3 and 4 in the morning
            if (!failed && Calendar.getInstance().get(Calendar.HOUR_OF_DAY) == 3 && SystemClock.elapsedRealtime() - loadedAt > NIGHTLY_AFTER_MS) load();
            handler.postDelayed(this, CHECK_MS);
        }
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        url = Prefs.url(this);
        if (url.isEmpty()) { openSetup(); finish(); return; }

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        setContentView(root);

        message = new TextView(this);
        message.setTextColor(Color.WHITE);
        message.setTextSize(22);
        message.setGravity(Gravity.CENTER);
        message.setPadding(80, 80, 80, 80);
        message.setBackgroundColor(Color.rgb(15, 23, 42));
        message.setVisibility(View.GONE);
        root.addView(message, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        makeWebView();
        load();
        handler.postDelayed(check, CHECK_MS);
        WakeService.sync(this);
    }

    private void makeWebView() {
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        web.setFocusable(false);   // the remote's keys come to us (BACK, MENU), not to the page
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);   // live video and alert sounds play by themselves
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(s.getUserAgentString() + " SignagePlayerTV/1.0");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new WebChromeClient() {
            // no grey "play" picture on a video before it starts
            @Override public Bitmap getDefaultVideoPoster() { return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888); }
        });
        root.addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void load() {
        handler.removeCallbacks(retry);
        failed = false;
        loadedAt = SystemClock.elapsedRealtime();
        web.loadUrl(url);
    }

    private void fail(String why) {
        if (failed) return;
        failed = true;
        message.setText("Can’t reach the signage server\n\n" + url + "\n" + why + "\n\nTrying again every 15 seconds…\n\nPress BACK twice to change the link");
        message.setVisibility(View.VISIBLE);
        handler.removeCallbacks(retry);
        handler.postDelayed(retry, RETRY_MS);
    }

    private class Client extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return false; }

        @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
            if (r.isForMainFrame()) fail(String.valueOf(e.getDescription()));
        }

        @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse resp) {
            if (r.isForMainFrame() && resp.getStatusCode() >= 400) fail("The server answered " + resp.getStatusCode());
        }

        @Override public void onPageFinished(WebView v, String u) {
            if (!failed) message.setVisibility(View.GONE);
        }

        // the page's process crashed or was killed for memory: build a new one rather than closing the app
        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            if (v != web) return true;
            root.removeView(web);
            web.destroy();
            makeWebView();
            load();
            return true;
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int k = e.getKeyCode();
        if (k == KeyEvent.KEYCODE_BACK || k == KeyEvent.KEYCODE_MENU || k == KeyEvent.KEYCODE_SETTINGS) {
            if (e.getAction() != KeyEvent.ACTION_UP) return true;
            long now = SystemClock.elapsedRealtime();
            if (k != KeyEvent.KEYCODE_BACK || now - backAt < 2500) { openSetup(); return true; }
            backAt = now;
            Toast.makeText(this, "Press BACK again to change the signage link", Toast.LENGTH_SHORT).show();
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    private void openSetup() {
        startActivity(new Intent(this, SetupActivity.class));
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // back from setup with a new link, or brought back on waking
        String now = Prefs.url(this);
        if (web != null && !now.equals(url)) { url = now; load(); }
        else if (web != null && failed) load();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web == null) return;
        String now = Prefs.url(this);
        if (!now.equals(url)) { url = now; load(); }
        web.onResume();
        web.resumeTimers();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    @Override
    protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (web != null) { root.removeView(web); web.destroy(); web = null; }
        super.onDestroy();
    }
}
