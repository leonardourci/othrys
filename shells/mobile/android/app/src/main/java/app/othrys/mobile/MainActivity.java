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
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    private static final String LOCAL_ORIGIN = "https://localhost";
    private SharedPreferences preferences;
    private String server;
    private AppUpdate appUpdate;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        appUpdate = new AppUpdate(this);
        preferences = getSharedPreferences("connection", MODE_PRIVATE);
        server = preferences.getString("server", null);
        ImageWebView webView = (ImageWebView) bridge.getWebView();
        removeNativeBridge(webView);
        webView.allowImagePaste(() -> {
            String current = webView.getUrl();
            return current != null && sameServer(Uri.parse(current));
        });
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            private String pageLoading;

            @Override
            public void onPageStarted(WebView view, String url, Bitmap icon) {
                webView.onMainFrameNavigation();
                super.onPageStarted(view, url, icon);
                pageLoading = url;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url.equals(pageLoading)) {
                    pageLoading = null;
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri destination = request.getUrl();
                String current = view.getUrl();
                boolean localPage = current != null && isLocal(Uri.parse(current));
                if (request.isForMainFrame() && localPage && "othrys".equals(destination.getScheme())
                        && "connect".equals(destination.getHost())) {
                    String address = destination.getQueryParameter("server");
                    if (validServer(address)) {
                        server = address;
                        preferences.edit().putString("server", server).apply();
                        view.loadUrl(server);
                        appUpdate.check(server);
                    }
                    return true;
                }
                if (isLocal(destination) || sameServer(destination)) {
                    return false;
                }
                if (request.isForMainFrame() && request.isRedirect()) {
                    showConnection(true);
                } else if (request.isForMainFrame() && isWeb(destination)) {
                    openInBrowser(destination);
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && !isLocal(request.getUrl())) {
                    showConnection(true);
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                if (error.getUrl().equals(pageLoading)) {
                    showConnection(true);
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 500 && !isLocal(request.getUrl())) {
                    showConnection(true);
                }
            }
        });
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                String current = webView.getUrl();
                if (current == null || !isLocal(Uri.parse(current))) {
                    showConnection(false);
                } else {
                    finish();
                }
            }
        });
        if (!validServer(server)) {
            server = null;
            showConnection(false);
        } else {
            webView.loadUrl(server);
            appUpdate.check(server);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (appUpdate != null) appUpdate.resume();
    }

    @Override
    public void onDestroy() {
        if (appUpdate != null) appUpdate.close();
        if (bridge != null) ((ImageWebView) bridge.getWebView()).stopImageReads();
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
            Toast.makeText(this, "No browser is available to open this link.", Toast.LENGTH_SHORT).show();
        }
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

    private void showConnection(boolean offline) {
        appUpdate.clearCheck();
        Uri.Builder page = Uri.parse(LOCAL_ORIGIN + "/index.html").buildUpon();
        if (server != null) page.appendQueryParameter("server", server);
        if (offline) page.appendQueryParameter("offline", "1");
        bridge.getWebView().loadUrl(page.build().toString());
    }
}
