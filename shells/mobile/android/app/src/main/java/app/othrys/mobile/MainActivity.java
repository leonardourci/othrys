package app.othrys.mobile;

import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.net.http.SslError;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    private static final String LOCAL_ORIGIN = "https://localhost";
    private SharedPreferences preferences;
    private String server;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        preferences = getSharedPreferences("connection", MODE_PRIVATE);
        server = preferences.getString("server", null);
        WebView webView = bridge.getWebView();
        // The remote interface needs only browser APIs, never Capacitor's native bridge.
        webView.removeJavascriptInterface("androidBridge");
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.removeWebMessageListener(webView, "androidBridge");
        }
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri destination = request.getUrl();
                boolean localPage = isLocal(Uri.parse(view.getUrl()));
                if (request.isForMainFrame() && localPage && "othrys".equals(destination.getScheme())
                        && "connect".equals(destination.getHost())) {
                    String address = destination.getQueryParameter("server");
                    if (validServer(address)) {
                        server = address;
                        preferences.edit().putString("server", server).apply();
                        view.loadUrl(server);
                    }
                    return true;
                }
                if (isLocal(destination) || sameServer(destination)) {
                    return false;
                }
                if (request.isForMainFrame() && isWeb(destination)) {
                    startActivity(new Intent(Intent.ACTION_VIEW, destination));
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
                showConnection(true);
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
                if (!isLocal(Uri.parse(webView.getUrl()))) {
                    showConnection(false);
                } else {
                    finish();
                }
            }
        });
        if (server == null) {
            showConnection(false);
        } else {
            webView.loadUrl(server);
        }
    }

    private boolean isWeb(Uri address) {
        return "https".equals(address.getScheme()) || "http".equals(address.getScheme());
    }

    private boolean isLocal(Uri address) {
        return "https".equals(address.getScheme()) && "localhost".equals(address.getHost()) && address.getPort() == -1;
    }

    private boolean validServer(String value) {
        if (value == null) return false;
        Uri address = Uri.parse(value);
        return isWeb(address) && address.getHost() != null && address.getUserInfo() == null && !isLocal(address);
    }

    private boolean sameServer(Uri address) {
        if (server == null) return false;
        Uri saved = Uri.parse(server);
        return saved.getScheme().equals(address.getScheme())
                && saved.getHost().equals(address.getHost()) && saved.getPort() == address.getPort();
    }

    private void showConnection(boolean offline) {
        Uri.Builder page = Uri.parse(LOCAL_ORIGIN + "/index.html").buildUpon();
        if (server != null) page.appendQueryParameter("server", server);
        if (offline) page.appendQueryParameter("offline", "1");
        bridge.getWebView().loadUrl(page.build().toString());
    }
}
