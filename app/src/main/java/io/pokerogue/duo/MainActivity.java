package io.pokerogue.duo;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Color;
import android.hardware.display.DisplayManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Display;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Primary-screen Activity loading live https://pokerogue.net/ in a fullscreen
 * WebView while driving the secondary-screen CompanionPresentation.
 */
public class MainActivity extends AppCompatActivity {

    private static final String TAG = "PokeRogueDuo";
    private static final String GAME_URL = "https://pokerogue.net/";
    private static final Pattern BATTLE_SCENE_SUPER = Pattern.compile("super\\((['\"`])battle\\1\\),");

    private WebView gameWebView;
    private DisplayManager displayManager;
    private CompanionPresentation presentation;
    private int attachedDisplayId = Display.INVALID_DISPLAY;
    private String lastStateJson = null;
    private boolean isResumed = false;
    private boolean textInputActive = false;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private final DisplayManager.DisplayListener displayListener = new DisplayManager.DisplayListener() {
        @Override
        public void onDisplayAdded(int displayId) {
            Log.i(TAG, "Display added: " + displayId);
            mainHandler.post(() -> syncPresentation());
        }

        @Override
        public void onDisplayRemoved(int displayId) {
            Log.i(TAG, "Display removed: " + displayId);
            if (displayId == attachedDisplayId) {
                mainHandler.post(() -> dismissPresentation());
            }
        }

        @Override
        public void onDisplayChanged(int displayId) {
            mainHandler.post(() -> syncPresentation());
        }
    };

    private class DuoBridge {
        @JavascriptInterface
        public void updateState(String json) {
            if (json == null) {
                return;
            }
            lastStateJson = json;
            mainHandler.post(() -> {
                if (isResumed && !textInputActive && (presentation == null || !presentation.isShowing())) {
                    syncPresentation();
                }
                if (presentation != null && presentation.isShowing()) {
                    presentation.pushStateJson(json);
                }
            });
        }

        @JavascriptInterface
        public void setTextInputActive(boolean active) {
            mainHandler.post(() -> {
                if (textInputActive == active) {
                    return;
                }
                textInputActive = active;
                Log.i(TAG, "Text input active=" + active + " (yielding Display 2 for IME)");
                if (active) {
                    // Dismiss/hide Presentation so Android's bottom-screen IME (Gboard) is
                    // 100% unobstructed and touchable on Display 2.
                    if (presentation != null && presentation.isShowing()) {
                        presentation.hide();
                    }
                } else {
                    syncPresentation();
                }
            });
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        WebView.setWebContentsDebuggingEnabled(true);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        root.setLayoutParams(new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        gameWebView = new WebView(this);
        gameWebView.setBackgroundColor(Color.BLACK);
        gameWebView.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        gameWebView.setFocusable(true);
        gameWebView.setFocusableInTouchMode(true);

        WebSettings settings = gameWebView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setSupportMultipleWindows(false);

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(gameWebView, true);

        gameWebView.addJavascriptInterface(new DuoBridge(), "DuoBridge");

        // Inject our clean-room companion hook at document-start on pokerogue.net so it
        // captures allBiomes, SpeciesDataMap, and runs before game scripts execute.
        String hookScript = readAssetText("companion-hook.js");
        if (hookScript != null && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(
                gameWebView,
                hookScript,
                Collections.singleton("https://pokerogue.net")
            );
            Log.i(TAG, "Registered document-start companion hook for https://pokerogue.net");
        }

        gameWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                if (consoleMessage.message().contains("[DuoHook]")) {
                    Log.i(TAG, consoleMessage.message());
                }
                return true;
            }
        });

        gameWebView.setWebViewClient(new WebViewClient() {
            @Nullable
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null
                        && "https".equals(uri.getScheme())
                        && "pokerogue.net".equals(uri.getHost())
                        && uri.getPath() != null
                        && uri.getPath().startsWith("/assets/battle-scene-")
                        && uri.getPath().endsWith(".js")) {
                    WebResourceResponse patched = fetchAndHookBattleScene(uri.toString(), request.getRequestHeaders());
                    if (patched != null) {
                        return patched;
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                Log.w(TAG, "Game WebView render process gone; recreating Activity");
                runOnUiThread(() -> recreate());
                return true;
            }
        });

        root.addView(gameWebView);
        setContentView(root);
        hideSystemUI();

        // Prevent accidental Back gesture/button from closing an active run
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (gameWebView != null && gameWebView.canGoBack()) {
                    String currentUrl = gameWebView.getUrl();
                    if (currentUrl != null && !currentUrl.startsWith(GAME_URL)) {
                        gameWebView.goBack();
                        return;
                    }
                }
                // Move to background rather than destroying the live game session
                moveTaskToBack(true);
            }
        });

        displayManager = (DisplayManager) getSystemService(Context.DISPLAY_SERVICE);
        if (displayManager != null) {
            displayManager.registerDisplayListener(displayListener, mainHandler);
        }

        gameWebView.loadUrl(GAME_URL);
        gameWebView.requestFocus();
    }

    @Nullable
    private WebResourceResponse fetchAndHookBattleScene(String urlString, Map<String, String> headers) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlString).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(20000);
            if (headers != null) {
                String ua = headers.get("User-Agent");
                if (ua != null) {
                    conn.setRequestProperty("User-Agent", ua);
                }
            }
            conn.setRequestProperty("Accept-Encoding", "identity");

            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                return null;
            }

            String body = readStreamUtf8(conn.getInputStream());
            Matcher matcher = BATTLE_SCENE_SUPER.matcher(body);
            if (matcher.find()) {
                String quote = matcher.group(1);
                String patched = matcher.replaceFirst("super(" + quote + "battle" + quote + "),window.__pkrScene=this,");
                Log.i(TAG, "Hooked BattleScene instance in " + urlString);
                Map<String, String> respHeaders = new HashMap<>();
                respHeaders.put("Access-Control-Allow-Origin", "https://pokerogue.net");
                respHeaders.put("Cache-Control", "no-store");
                return new WebResourceResponse(
                    "application/javascript",
                    "utf-8",
                    200,
                    "OK",
                    respHeaders,
                    new java.io.ByteArrayInputStream(patched.getBytes(StandardCharsets.UTF_8))
                );
            }
            Log.w(TAG, "BattleScene super('battle') anchor not found in " + urlString);
        } catch (Exception e) {
            Log.e(TAG, "Error hooking BattleScene chunk: " + urlString, e);
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
        return null;
    }

    @Nullable
    private String readAssetText(String name) {
        try (InputStream is = getAssets().open(name)) {
            return readStreamUtf8(is);
        } catch (Exception e) {
            Log.e(TAG, "Failed to read asset " + name, e);
            return null;
        }
    }

    private static String readStreamUtf8(InputStream is) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = is.read(buf)) != -1) {
            out.write(buf, 0, n);
        }
        return out.toString(StandardCharsets.UTF_8.name());
    }

    private Display findSecondaryDisplay() {
        if (displayManager == null) {
            return null;
        }
        Display[] presDisplays = displayManager.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION);
        for (Display d : presDisplays) {
            if (d.getDisplayId() != Display.DEFAULT_DISPLAY && d.getState() != Display.STATE_OFF) {
                return d;
            }
        }
        Display[] allDisplays = displayManager.getDisplays();
        for (Display d : allDisplays) {
            if (d.getDisplayId() != Display.DEFAULT_DISPLAY && d.getState() != Display.STATE_OFF) {
                return d;
            }
        }
        return null;
    }

    private void syncPresentation() {
        if (!isResumed || isFinishing() || isDestroyed()) {
            dismissPresentation();
            return;
        }
        if (textInputActive) {
            if (presentation != null && presentation.isShowing()) {
                presentation.hide();
            }
            return;
        }
        Display secondary = findSecondaryDisplay();
        if (secondary == null) {
            dismissPresentation();
            return;
        }
        if (presentation != null && attachedDisplayId == secondary.getDisplayId()) {
            if (!presentation.isShowing()) {
                try {
                    presentation.show();
                    if (lastStateJson != null) {
                        presentation.pushStateJson(lastStateJson);
                    }
                } catch (Exception e) {
                    Log.w(TAG, "Error re-showing CompanionPresentation; recreating", e);
                    dismissPresentation();
                }
            }
            if (presentation != null && presentation.isShowing()) {
                return;
            }
        }
        dismissPresentation();
        try {
            presentation = new CompanionPresentation(this, secondary, lastStateJson);
            presentation.show();
            attachedDisplayId = secondary.getDisplayId();
            Log.i(TAG, "Showing CompanionPresentation on displayId=" + attachedDisplayId + " (" + secondary.getName() + ")");
        } catch (Exception e) {
            Log.e(TAG, "Failed to show CompanionPresentation", e);
            presentation = null;
            attachedDisplayId = Display.INVALID_DISPLAY;
        }
    }

    private void dismissPresentation() {
        if (presentation != null) {
            try {
                if (presentation.isShowing()) {
                    presentation.dismiss();
                }
            } catch (Exception e) {
                Log.w(TAG, "Error dismissing CompanionPresentation", e);
            }
            presentation = null;
        }
        attachedDisplayId = Display.INVALID_DISPLAY;
    }

    @Override
    protected void onResume() {
        super.onResume();
        isResumed = true;
        if (gameWebView != null) {
            gameWebView.onResume();
            gameWebView.requestFocus();
        }
        hideSystemUI();
        mainHandler.post(this::syncPresentation);
    }

    @Override
    protected void onPause() {
        super.onPause();
        isResumed = false;
        CookieManager.getInstance().flush();
        if (gameWebView != null) {
            gameWebView.onPause();
        }
        dismissPresentation();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (displayManager != null) {
            displayManager.unregisterDisplayListener(displayListener);
        }
        dismissPresentation();
        if (gameWebView != null) {
            gameWebView.destroy();
            gameWebView = null;
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemUI();
        }
    }

    private void hideSystemUI() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                );
            }
        } else {
            //noinspection deprecation
            getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_FULLSCREEN
            );
        }
    }
}
