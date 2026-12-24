package app.lazysh.webviewbench;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.PixelCopy;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;

/** Throwaway host of the terminal benchmark page in the Android System WebView (#1323): a full-window WebView with remote debugging, nothing else. */
public class WebActivity extends Activity {
    // Started without a url (waydroid app launch): the page bench/waydroid-webview-check.ts serves on the Waydroid bridge.
    private static final String CHECK_PAGE = "http://192.168.240.1:8765/";
    private WebView view;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        WebView.setWebContentsDebuggingEnabled(true);
        view = new WebView(this);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onReceivedTitle(WebView page, String title) {
                // The window may still be in its start animation; give it a moment before reading its pixels.
                if ("drawn".equals(title)) page.postDelayed(WebActivity.this::report, 500);
            }
        });
        setContentView(view);
        load(getIntent().getStringExtra("url"));
    }

    @Override
    protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        load(intent.getStringExtra("url"));
    }

    private void load(String url) {
        view.loadUrl(url == null ? CHECK_PAGE : url);
    }

    /** Reads the composited centre pixel of this window and sends it back through the page: no adb or root needed to see that it drew. */
    private void report() {
        int[] at = new int[2];
        view.getLocationInWindow(at);
        int x = at[0] + view.getWidth() / 2, y = at[1] + view.getHeight() / 2;
        Bitmap pixel = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
        PixelCopy.request(getWindow(), new Rect(x, y, x + 1, y + 1), pixel, copied -> view.evaluateJavascript(
                "fetch('/report?copy=" + copied + "&pixel=" + String.format("%06x", pixel.getPixel(0, 0) & 0xffffff)
                        + "&separateRenderer=" + (view.getWebViewRenderProcess() != null) + "')", null),
                new Handler(Looper.getMainLooper()));
    }
}
