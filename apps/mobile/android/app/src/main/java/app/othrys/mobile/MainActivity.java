package app.othrys.mobile;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.net.http.SslError;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.OnBackPressedCallback;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import app.othrys.mobile.notifications.NotificationBridge;
import app.othrys.mobile.notifications.NotificationDisplay;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.ArrayDeque;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
    private static final Pattern CHROMIUM_VERSION = Pattern.compile("(?:^|\\s)Chrome/(\\d+)\\.");
    private static final String LOCAL_ORIGIN = "https://localhost";
    private static final String CLOSE_OPEN_CARD = "(function(){if(history.state&&history.state.floatingCard){history.back();return true}return false})()";
    private SharedPreferences preferences;
    private String server;
    private AppUpdate appUpdate;
    private JSONObject nativeSurface;
    private Runnable surfaceAction;
    private Runnable surfaceDismiss;
    private String displayedError;
    private final ArrayDeque<String> deferredErrors = new ArrayDeque<>();
    private boolean checkUpdateOnPageFinished;
    private String pageLoading;
    private NotificationBridge notifications;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (bridge == null) return;
        appUpdate = new AppUpdate(this);
        preferences = getSharedPreferences("connection", MODE_PRIVATE);
        server = preferences.getString("server", null);
        ImageWebView webView = (ImageWebView) bridge.getWebView();
        removeNativeBridge(webView);
        notifications = new NotificationBridge(this, webView);
        String notificationUrl = notifications.acceptTap(getIntent());
        if (notificationUrl != null) {
            server = NotificationDisplay.origin(notificationUrl);
            preferences.edit().putString("server", server).apply();
        }
        webView.allowImagePaste(() -> {
            String current = webView.getUrl();
            return current != null && sameServer(Uri.parse(current));
        }, this::showNativeError);
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap icon) {
                pageLoading = url;
                notifications.pageStarted();
                webView.onMainFrameNavigation();
                clearPageState();
                super.onPageStarted(view, url, icon);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url.equals(pageLoading)) {
                    pageLoading = null;
                    notifications.pageFinished(url);
                    publishNativeSurface();
                    if (checkUpdateOnPageFinished && sameServer(Uri.parse(url))) {
                        checkUpdateOnPageFinished = false;
                        if (!BuildConfig.NOTIFICATION_TRIAL) appUpdate.check(server);
                    }
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri destination = request.getUrl();
                String current = view.getUrl();
                boolean surfaceRequest = "othrys".equals(destination.getScheme()) && "surface".equals(destination.getHost());
                if (request.isForMainFrame() && pageLoading == null && surfaceRequest && showsNativeSurface(current)) {
                    actOnSurface(destination.getQueryParameter("token"), destination.getQueryParameter("action"));
                    return true;
                }
                boolean localPage = current != null && isLocal(Uri.parse(current));
                if (request.isForMainFrame() && localPage && "othrys".equals(destination.getScheme())
                        && "connect".equals(destination.getHost())) {
                    String address = destination.getQueryParameter("server");
                    if (validServer(address)) {
                        server = address;
                        preferences.edit().putString("server", server).apply();
                        connect(view);
                    }
                    return true;
                }
                if (isLocal(destination) || sameServer(destination)) {
                    return false;
                }
                if (request.isForMainFrame() && request.isRedirect()) {
                    showConnection("redirect");
                } else if (request.isForMainFrame() && isWeb(destination)) {
                    openInBrowser(destination);
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && !isLocal(request.getUrl())) {
                    showConnection(problem(error.getErrorCode()));
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                if (error.getUrl().equals(pageLoading)) {
                    showConnection("certificate");
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (!request.isForMainFrame() || isLocal(request.getUrl())) return;
                if (response.getStatusCode() >= 500) {
                    showConnection("stopped");
                } else if (response.getStatusCode() == 403 && request.getUrl().toString().equals(server)) {
                    showConnection("refused");
                }
            }
        });
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (nativeSurface != null && nativeSurface.has("action")) {
                    actOnSurface(nativeSurface.optString("token"), "dismiss");
                    return;
                }
                String current = webView.getUrl();
                if (current == null) {
                    showConnection(null);
                } else if (isLocal(Uri.parse(current))) {
                    finish();
                } else {
                    webView.evaluateJavascript(CLOSE_OPEN_CARD, closed -> {
                        if (!"true".equals(closed)) showConnection(null);
                    });
                }
            }
        });
        if (!validServer(server)) {
            server = null;
            showConnection(null);
        } else {
            connect(webView);
        }
    }

    @Override
    protected void load() {
        WebView view = findViewById(R.id.webview);
        if (needsWebViewUpdate(view.getSettings().getUserAgentString(),
                getResources().getInteger(R.integer.minimum_webview_major))) {
            view.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView webView, WebResourceRequest request) {
                    if (request.isForMainFrame() && "https://play.google.com/store/apps/details?id=com.google.android.webview"
                            .equals(request.getUrl().toString())) {
                        openStoreIfAvailable(request.getUrl());
                    }
                    return true;
                }
            });
            view.loadUrl("file:///android_asset/webview-update.html");
            return;
        }
        super.load();
    }

    private void openStoreIfAvailable(Uri store) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, store));
        } catch (ActivityNotFoundException noStoreOrBrowser) {
            return;
        }
    }

    static boolean needsWebViewUpdate(String userAgent, int minimumMajor) {
        if (userAgent == null) return false;
        Matcher engine = CHROMIUM_VERSION.matcher(userAgent);
        if (!engine.find()) return false;
        try {
            int major = Integer.parseInt(engine.group(1));
            return major > 0 && major < minimumMajor;
        } catch (NumberFormatException unknownVersion) {
            return false;
        }
    }

    private void connect(WebView view) {
        checkUpdateOnPageFinished = true;
        notifications.connect(server);
        String notification = notifications.pendingUrl(server);
        view.loadUrl(notification == null ? server : notification);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (notifications == null) return;
        String target = notifications.acceptTap(intent);
        if (target == null) return;
        WebView view = bridge.getWebView();
        String current = view.getUrl();
        if (sameServer(Uri.parse(target)) && pageLoading == null && current != null && sameServer(Uri.parse(current))) return;
        server = NotificationDisplay.origin(target);
        preferences.edit().putString("server", server).apply();
        connect(view);
    }

    @Override
    public void onResume() {
        super.onResume();
        if (appUpdate != null) appUpdate.resume();
        if (notifications != null) notifications.resume();
    }

    @Override
    public void onDestroy() {
        if (appUpdate != null) appUpdate.close();
        if (notifications != null) notifications.close();
        if (bridge != null) ((ImageWebView) bridge.getWebView()).stopImageReads();
        else {
            ImageWebView fallback = findViewById(R.id.webview);
            if (fallback != null) {
                fallback.stopImageReads();
                fallback.destroy();
            }
        }
        super.onDestroy();
    }

    private void removeNativeBridge(WebView webView) {
        webView.removeJavascriptInterface("androidBridge");
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.removeWebMessageListener(webView, "androidBridge");
        }
    }

    private void openInBrowser(Uri address) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, address));
        } catch (ActivityNotFoundException error) {
            showNativeError("No browser is available to open this link.");
        }
    }

    void showNativeError(String message) {
        if (nativeSurface != null) {
            deferredErrors.add(message);
            return;
        }
        showNativeNotice("Othrys", message);
        displayedError = message;
    }

    String showNativeNotice(String title, String message) {
        return showNativeSurface(title, message, null, null, null, null, null);
    }

    String showNativeSurface(String title, String message, String label, String dismissLabel, String action,
                           Runnable runAction, Runnable dismiss) {
        if (displayedError != null) {
            deferredErrors.addFirst(displayedError);
            displayedError = null;
        }
        if (surfaceDismiss != null) surfaceDismiss.run();
        String token = UUID.randomUUID().toString();
        try {
            JSONObject surface = new JSONObject().put("title", title).put("message", message)
                    .put("token", token);
            if (action != null) surface.put("action", action).put("label", label).put("dismissLabel", dismissLabel);
            nativeSurface = surface;
        } catch (JSONException error) {
            throw new IllegalStateException(error);
        }
        surfaceAction = runAction;
        surfaceDismiss = dismiss;
        publishNativeSurface();
        return token;
    }

    private void actOnSurface(String token, String action) {
        if (nativeSurface == null || !nativeSurface.optString("token").equals(token)) return;
        boolean dismissing = "dismiss".equals(action);
        if (!dismissing && (surfaceAction == null || !nativeSurface.optString("action").equals(action))) return;
        Runnable callback = dismissing ? surfaceDismiss : surfaceAction;
        clearNativeSurface();
        if (callback != null) callback.run();
        showDeferredError();
    }

    void showDeferredError() {
        if (nativeSurface == null && !deferredErrors.isEmpty()) {
            showNativeError(deferredErrors.remove());
        }
    }

    private void clearNativeSurface() {
        nativeSurface = null;
        displayedError = null;
        surfaceAction = null;
        surfaceDismiss = null;
        publishNativeSurface();
    }

    void clearNativeSurface(String token) {
        if (nativeSurface != null && nativeSurface.optString("token").equals(token)) clearNativeSurface();
    }

    private void publishNativeSurface() {
        if (pageLoading != null || isFinishing() || isDestroyed()) return;
        WebView view = bridge.getWebView();
        if (!showsNativeSurface(view.getUrl())) return;
        view.evaluateJavascript("window.othrysNativeSurface=" + (nativeSurface == null ? "null" : nativeSurface.toString())
                + ";window.dispatchEvent(new Event('othrys-native-surface'));", null);
    }

    private boolean showsNativeSurface(String url) {
        if (url == null) return false;
        Uri page = Uri.parse(url);
        return sameServer(page) || isLocal(page);
    }

    private boolean isWeb(Uri address) {
        return "https".equals(address.getScheme()) || "http".equals(address.getScheme());
    }

    private boolean isLocal(Uri address) {
        return "https".equals(address.getScheme()) && "localhost".equals(address.getHost()) && effectivePort(address) == 443;
    }

    private boolean validServer(String value) {
        if (value == null) return false;
        Uri address = Uri.parse(value);
        return isWeb(address) && address.getHost() != null && address.getUserInfo() == null && !isLocal(address);
    }

    private boolean sameServer(Uri address) {
        if (!validServer(server)) return false;
        Uri saved = Uri.parse(server);
        return saved.getScheme().equals(address.getScheme())
                && saved.getHost().equalsIgnoreCase(address.getHost())
                && effectivePort(saved) == effectivePort(address);
    }

    private int effectivePort(Uri address) {
        int port = address.getPort();
        if (port != -1) return port;
        return "https".equals(address.getScheme()) ? 443 : 80;
    }

    private String problem(int errorCode) {
        switch (errorCode) {
            case WebViewClient.ERROR_HOST_LOOKUP:
                return "name";
            case WebViewClient.ERROR_CONNECT:
            case WebViewClient.ERROR_IO:
            case WebViewClient.ERROR_TIMEOUT:
                return "silent";
            case WebViewClient.ERROR_FAILED_SSL_HANDSHAKE:
                return "certificate";
            default:
                return "other";
        }
    }

    private void showConnection(String problem) {
        checkUpdateOnPageFinished = false;
        appUpdate.clearCheck();
        Uri.Builder page = Uri.parse(LOCAL_ORIGIN + "/index.html").buildUpon();
        String displayedServer = server;
        if (displayedServer == null && !BuildConfig.NOTIFICATION_TRIAL) {
            String trialServer = getString(R.string.notification_trial_server);
            if (validServer(trialServer)) displayedServer = trialServer;
        }
        if (displayedServer != null) page.appendQueryParameter("server", displayedServer);
        if (problem != null) page.appendQueryParameter("offline", "1").appendQueryParameter("problem", problem);
        bridge.getWebView().loadUrl(page.build().toString());
    }

    private void clearPageState() {
        Runnable dismiss = surfaceDismiss;
        deferredErrors.clear();
        clearNativeSurface();
        if (dismiss != null) dismiss.run();
    }
}
