package app.othrys.mobile.notifications;

import android.Manifest;
import android.app.Activity;
import android.app.Instrumentation;
import android.content.pm.PackageManager;
import android.os.ParcelFileDescriptor;
import android.view.accessibility.AccessibilityNodeInfo;
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry;
import androidx.test.runner.lifecycle.Stage;
import java.util.Scanner;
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
import app.othrys.mobile.BuildConfig;
import app.othrys.mobile.R;
import org.junit.Test;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

@SdkSuppress(minSdkVersion = 26)
public class NotificationBridgeTest {
    private static final String ORIGIN = "https://notifications.test";
    private static final long CALLBACK_SECONDS = 10;
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private WebView view;

    @Test public void freshTrialPrefillsTheAddressWithoutConnectingOrSavingIt() throws Exception {
        assumeTrue(BuildConfig.NOTIFICATION_TRIAL);
        Context context = instrumentation.getTargetContext();
        var preferences = context.getSharedPreferences("connection", Context.MODE_PRIVATE);
        String previous = preferences.getString("server", null);
        preferences.edit().remove("server").commit();
        MainActivity activity = null;
        Instrumentation.ActivityMonitor external = null;
        try {
            activity = (MainActivity) instrumentation.startActivitySync(new Intent(context, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            MainActivity running = activity;
            instrumentation.runOnMainSync(() -> view = running.getBridge().getWebView());
            awaitPage("location.origin==='https://localhost' && document.querySelector('input')!==null");
            String expected = context.getString(R.string.notification_trial_server);
            assertEquals("The fixture must exercise a nonempty trial address", "https://notifications.example/titan/default/settings/access/", expected);
            assertEquals("\"" + expected + "\"", evaluate("document.querySelector('input').value"));
            assertEquals("false", evaluate("new URL(location.href).searchParams.has('offline') || new URL(location.href).searchParams.has('problem')"));
            assertFalse("Only pressing Connect may save the trial address", preferences.contains("server"));
            CountDownLatch openedOutside = new CountDownLatch(1);
            external = new Instrumentation.ActivityMonitor() {
                @Override public Instrumentation.ActivityResult onStartActivity(Intent intent) {
                    if (Intent.ACTION_VIEW.equals(intent.getAction()) && expected.equals(intent.getDataString())) {
                        openedOutside.countDown();
                        return new Instrumentation.ActivityResult(0, null);
                    }
                    return null;
                }
            };
            instrumentation.addMonitor(external);
            evaluate("location.href='" + expected + "'");
            assertTrue("The prefill must not trust its origin before Connect", openedOutside.await(CALLBACK_SECONDS, TimeUnit.SECONDS));
        } finally {
            if (external != null) instrumentation.removeMonitor(external);
            if (activity != null) {
                MainActivity running = activity;
                instrumentation.runOnMainSync(running::finish);
            }
            if (previous == null) preferences.edit().remove("server").commit();
            else preferences.edit().putString("server", previous).commit();
        }
    }

    @Test public void inlineTrustedRequestGetsAReplyBeforeThePageFinishedCallback() throws Exception {
        String script = "othrysNotifications.onmessage=e=>{if(JSON.parse(e.data).id==='11111111-1111-4111-8111-111111111111')notificationTestReceipt.postMessage('received')};"
                + "othrysNotifications.postMessage(JSON.stringify({id:'11111111-1111-4111-8111-111111111111',installation:'made-up-native-test',action:'status'}));";
        trustedPage(script, "A trusted inline request must be answered before onPageFinished");
    }

    @Test public void arrivalReplyComesFromDisplayAndNotReadMarkers() throws Exception {
        String script = "othrysNotifications.onmessage=e=>{if(JSON.parse(e.data).id==='11111111-1111-4111-8111-111111111111')notificationTestReceipt.postMessage('received')};"
                + "othrysNotifications.postMessage(JSON.stringify({id:'11111111-1111-4111-8111-111111111111',installation:'made-up-native-test',action:'status'}));";
        trustedPage(script, "The trusted test page must connect", running -> {
            NotificationStore store = new NotificationStore(instrumentation.getTargetContext());
            var device = store.devices().get(0);
            String notice = "55555555-5555-4555-8555-555555555555";
            long now = System.currentTimeMillis();
            long ttl = NotificationDisplay.markerTtl(instrumentation.getTargetContext());
            store.rememberRead(device.id, Set.of(notice), now, ttl);
            assertFalse(store.shown(device.id, notice, now, ttl));
            evaluate("window.testArrival=null;othrysNotifications.onmessage=e=>{const m=JSON.parse(e.data);if(m.result&&typeof m.result.shown==='boolean')window.testArrival=m.result.shown};"
                    + "othrysNotifications.postMessage(JSON.stringify({id:'22222222-2222-4222-8222-222222222222',installation:'made-up-native-test',action:'shown',notice:'" + notice + "'}));");
            awaitPage("window.testArrival===false");
            String displayed = "66666666-6666-4666-8666-666666666666";
            store.change(device.id, current -> current.enabled = true);
            store.display(NotificationStore.instance(device), displayed, now, ttl, () -> {});
            evaluate("window.testArrival=null;othrysNotifications.postMessage(JSON.stringify({id:'33333333-3333-4333-8333-333333333333',installation:'made-up-native-test',action:'shown',notice:'" + displayed + "'}));");
            awaitPage("window.testArrival===true");
            evaluate("window.testArrival=null;othrysNotifications.postMessage(JSON.stringify({id:'77777777-7777-4777-8777-777777777777',installation:'another-made-up-installation',action:'shown',notice:'" + displayed + "'}));");
            awaitPage("window.testArrival===false");
        });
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

    @SdkSuppress(minSdkVersion = 33)
    @Test public void deniedPermissionAcrossRecreationSavesOffAndALaterOsGrantDoesNotEnableIt() throws Exception {
        Context context = instrumentation.getTargetContext();
        assertFalse("This test needs the notification permission not yet granted", NotificationDisplay.allowed(context));
        String script = "othrysNotifications.postMessage(JSON.stringify({id:'44444444-4444-4444-8444-444444444444',installation:'made-up-permission',action:'enable'}));"
                + "notificationTestReceipt.postMessage('received');";
        trustedPage(script, "The page must run its enable request", running -> {
            NotificationStore saved = new NotificationStore(context);
            awaitTrue("The enable request must wait for the OS permission", () -> saved.preferences().getString("permission-device", null) != null);
            assertFalse("Enable stays Off until the OS accepts", saved.devices().get(0).enabled);
            forgetServerSoRecreatedActivityStaysOnTheLocalPage(context);
            instrumentation.runOnMainSync(running::recreate);
            awaitTrue("The OS permission dialog must appear", this::clickDeny);
            awaitTrue("The denial must reach the recreated activity", () -> saved.preferences().getString("permission-device", null) == null);
            assertFalse(saved.devices().get(0).enabled);
            var grant = instrumentation.getUiAutomation()
                    .executeShellCommand("pm grant " + context.getPackageName() + " android.permission.POST_NOTIFICATIONS");
            try (var input = new ParcelFileDescriptor.AutoCloseInputStream(grant); var output = new Scanner(input)) {
                while (output.hasNextLine()) output.nextLine();
            }
            assertEquals("The OS must now grant the notification permission", PackageManager.PERMISSION_GRANTED,
                    context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS));
            MainActivity[] recreated = new MainActivity[1];
            awaitTrue("The recreated activity must be resumed", () -> {
                instrumentation.runOnMainSync(() -> {
                    for (Activity current : ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED)) {
                        if (current instanceof MainActivity && current != running) recreated[0] = (MainActivity) current;
                    }
                });
                return recreated[0] != null;
            });
            instrumentation.runOnMainSync(() -> instrumentation.callActivityOnResume(recreated[0]));
            instrumentation.waitForIdleSync();
            assertFalse("A later OS grant must not enable the device", new NotificationStore(context).devices().get(0).enabled);
        });
    }

    private static void forgetServerSoRecreatedActivityStaysOnTheLocalPage(Context context) {
        context.getSharedPreferences("connection", Context.MODE_PRIVATE).edit().remove("server").commit();
    }

    private interface Check { void run(MainActivity activity) throws Exception; }

    private interface Condition { boolean met() throws Exception; }

    private void awaitTrue(String failure, Condition condition) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + TimeUnit.SECONDS.toMillis(CALLBACK_SECONDS);
        while (SystemClock.elapsedRealtime() < deadline) {
            if (condition.met()) return;
            SystemClock.sleep(100);
        }
        fail(failure);
    }

    private boolean clickDeny() {
        AccessibilityNodeInfo root = instrumentation.getUiAutomation().getRootInActiveWindow();
        if (root == null) return false;
        var buttons = root.findAccessibilityNodeInfosByViewId("com.android.permissioncontroller:id/permission_deny_button");
        return !buttons.isEmpty() && buttons.get(0).performAction(AccessibilityNodeInfo.ACTION_CLICK);
    }

    private void trustedPage(String script, String failure) throws Exception {
        trustedPage(script, failure, running -> { });
    }

    private void trustedPage(String script, String failure, Check check) throws Exception {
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
            awaitTrue("The request must create the device", () -> new NotificationStore(context).devices().size() == 1);
            check.run(activity);
        } finally {
            if (activity != null) {
                MainActivity running = activity;
                instrumentation.runOnMainSync(running::finish);
                instrumentation.runOnMainSync(() -> {
                    for (Activity current : ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED)) current.finish();
                });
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
