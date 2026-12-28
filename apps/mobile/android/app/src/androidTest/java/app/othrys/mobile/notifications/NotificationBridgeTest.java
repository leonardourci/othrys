// Runs for: apps/mobile
package app.othrys.mobile.notifications;

import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.SystemClock;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.webkit.WebViewCompat;
import app.othrys.mobile.MainActivity;
import org.junit.Test;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

@SdkSuppress(minSdkVersion = 26)
public class NotificationBridgeTest {
    private static final String ORIGIN = "https://notifications.test";
    private static final long CALLBACK_SECONDS = 10;
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private WebView view;

    @Test public void inlineTrustedRequestGetsAReplyBeforeThePageFinishedCallback() throws Exception {
        String script = "othrysNotifications.onmessage=e=>{if(JSON.parse(e.data).id==='11111111-1111-4111-8111-111111111111')notificationTestReceipt.postMessage('received')};"
                + "othrysNotifications.postMessage(JSON.stringify({id:'11111111-1111-4111-8111-111111111111',installation:'made-up-native-test',action:'status'}));";
        trustedPage(script, "A trusted inline request must be answered before onPageFinished");
    }

    @Test public void malformedRequestGetsAPromptErrorBeforeALaterValidRequest() throws Exception {
        String script = "let failed=false;"
                + "othrysNotifications.onmessage=e=>{const m=JSON.parse(e.data);"
                + "if(m.id==='22222222-2222-4222-8222-222222222222'&&typeof m.error==='string')failed=true;"
                + "if(m.id==='33333333-3333-4333-8333-333333333333'&&failed)notificationTestReceipt.postMessage('received')};"
                + "othrysNotifications.postMessage(JSON.stringify({id:'22222222-2222-4222-8222-222222222222',installation:'made-up-malformed',action:'opened'}));"
                + "othrysNotifications.postMessage(JSON.stringify({id:'33333333-3333-4333-8333-333333333333',installation:'made-up-native-test',action:'status'}));";
        trustedPage(script, "A malformed request must get an error reply without waiting for the page timeout");
    }

    private void trustedPage(String script, String failure) throws Exception {
        Context context = instrumentation.getTargetContext();
        var preferences = context.getSharedPreferences("connection", Context.MODE_PRIVATE);
        String previous = preferences.getString("server", null);
        preferences.edit().remove("server").commit();
        context.getSharedPreferences("notifications", Context.MODE_PRIVATE).edit().clear().commit();
        MainActivity activity = null;
        CountDownLatch received = new CountDownLatch(1);
        AtomicReference<WebViewClient> navigation = new AtomicReference<>();
        try {
            activity = (MainActivity) instrumentation.startActivitySync(new Intent(context, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            MainActivity running = activity;
            instrumentation.runOnMainSync(() -> {
                view = running.getBridge().getWebView();
                navigation.set(view.getWebViewClient());
                WebViewCompat.addWebMessageListener(view, "notificationTestReceipt", Set.of(ORIGIN), (source, message, origin, mainFrame, reply) -> {
                    if (mainFrame && "received".equals(message.getData())) received.countDown();
                });
                view.setWebViewClient(new WebViewClient() {
                    @Override public void onPageStarted(WebView source, String url, Bitmap icon) { navigation.get().onPageStarted(source, url, icon); }
                    @Override public void onPageFinished(WebView source, String url) {
                        if (!url.startsWith(ORIGIN)) navigation.get().onPageFinished(source, url);
                    }
                    @Override public boolean shouldOverrideUrlLoading(WebView source, WebResourceRequest request) {
                        return navigation.get().shouldOverrideUrlLoading(source, request);
                    }
                    @Override public WebResourceResponse shouldInterceptRequest(WebView source, WebResourceRequest request) {
                        if (!ORIGIN.equals(NotificationDisplay.origin(request.getUrl().toString()))) return navigation.get().shouldInterceptRequest(source, request);
                        String html = "<!doctype html><p>Made-up native bridge page</p><script>" + script + "</script>";
                        return new WebResourceResponse("text/html", "UTF-8", new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8)));
                    }
                });
            });
            awaitPage("location.origin==='https://localhost' && document.readyState==='complete'");
            String destination = "othrys://connect?server=" + Uri.encode(ORIGIN + "/");
            evaluate("location.href='" + destination + "'");
            assertTrue(failure, received.await(CALLBACK_SECONDS, TimeUnit.SECONDS));
            assertEquals(1, new NotificationStore(context).devices().size());
            instrumentation.runOnMainSync(() -> navigation.get().onPageFinished(view, ORIGIN + "/"));
        } finally {
            if (activity != null) {
                MainActivity running = activity;
                instrumentation.runOnMainSync(running::finish);
            }
            if (previous == null) preferences.edit().remove("server").commit();
            else preferences.edit().putString("server", previous).commit();
        }
    }

    private String evaluate(String script) throws Exception {
        AtomicReference<String> value = new AtomicReference<>();
        CountDownLatch returned = new CountDownLatch(1);
        instrumentation.runOnMainSync(() -> view.evaluateJavascript(script, result -> { value.set(result); returned.countDown(); }));
        assertTrue("WebView evaluation must return", returned.await(CALLBACK_SECONDS, TimeUnit.SECONDS));
        return value.get();
    }

    private void awaitPage(String condition) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + TimeUnit.SECONDS.toMillis(CALLBACK_SECONDS);
        while (SystemClock.elapsedRealtime() < deadline) if ("true".equals(evaluate(condition))) return;
        fail("The local connection page did not become ready");
    }
}
