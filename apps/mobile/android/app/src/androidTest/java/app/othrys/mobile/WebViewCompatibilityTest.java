package app.othrys.mobile;

import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 26)
public class WebViewCompatibilityTest {
    private static final long CALLBACK_TIMEOUT_SECONDS = 10;
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private WebView view;

    @Test public void installedProviderGetsTheConnectionPageOrAnExternalStoreLink() throws Exception {
        Context context = instrumentation.getTargetContext();
        SharedPreferences preferences = context.getSharedPreferences("connection", Context.MODE_PRIVATE);
        String previous = preferences.getString("server", null);
        preferences.edit().remove("server").commit();
        MainActivity activity = null;
        Instrumentation.ActivityMonitor store = null;
        try {
            activity = (MainActivity) instrumentation.startActivitySync(new Intent(context, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            MainActivity running = activity;
            AtomicReference<String> version = new AtomicReference<>();
            instrumentation.runOnMainSync(() -> {
                view = running.findViewById(R.id.webview);
                view.getSettings().setJavaScriptEnabled(true);
                version.set(view.getSettings().getUserAgentString());
            });
            Matcher chromium = Pattern.compile("Chrome/(\\d+)\\.").matcher(version.get());
            assertTrue(chromium.find());
            int major = Integer.parseInt(chromium.group(1));
            boolean obsolete = major < context.getResources().getInteger(R.integer.minimum_webview_major);
            String expected = obsolete ? "Update Android System WebView to use Othrys." : "Connect to your Othrys";
            waitFor("document.body && document.body.innerText.indexOf('" + expected + "') !== -1");
            assertEquals("No native bridge is exposed", "\"undefined\"", evaluate("typeof window.androidBridge"));
            if (!obsolete) {
                assertEquals("false", evaluate("document.body.innerText.indexOf('Update Android System WebView') !== -1"));
                return;
            }
            CountDownLatch openedStore = new CountDownLatch(1);
            AtomicReference<Intent> destination = new AtomicReference<>();
            store = new Instrumentation.ActivityMonitor() {
                @Override public Instrumentation.ActivityResult onStartActivity(Intent intent) {
                    destination.set(intent);
                    openedStore.countDown();
                    return new Instrumentation.ActivityResult(0, null);
                }
            };
            instrumentation.addMonitor(store);
            assertEquals("1", evaluate("document.querySelectorAll('a').length"));
            assertEquals("\"https://play.google.com/store/apps/details?id=com.google.android.webview\"",
                    evaluate("document.querySelector('a').href"));
            evaluate("document.querySelector('a').click()");
            assertTrue("The store must open outside the WebView", openedStore.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
            assertEquals(Intent.ACTION_VIEW, destination.get().getAction());
            assertEquals("https://play.google.com/store/apps/details?id=com.google.android.webview", destination.get().getDataString());
            assertEquals("\"file:///android_asset/webview-update.html\"", evaluate("location.href"));
        } finally {
            if (store != null) instrumentation.removeMonitor(store);
            if (activity != null) {
                MainActivity running = activity;
                instrumentation.runOnMainSync(running::finish);
            }
            if (previous == null) preferences.edit().remove("server").commit();
            else preferences.edit().putString("server", previous).commit();
        }
    }

    @Test public void engineVersionDoesNotConfuseVendorPackageVersionsWithChromium() {
        assertTrue(MainActivity.needsWebViewUpdate("Mozilla/5.0 (Linux; Android 11; wv) Chrome/83.0.4103.106", 111));
        assertTrue(MainActivity.needsWebViewUpdate("Mozilla/5.0 Chrome/110.0.0.0", 111));
        assertFalse(MainActivity.needsWebViewUpdate("Mozilla/5.0 Chrome/111.0.0.0", 111));
        assertFalse(MainActivity.needsWebViewUpdate("Mozilla/5.0 Chrome/133.0.6943.137", 111));
        assertFalse(MainActivity.needsWebViewUpdate("Mozilla/5.0 HuaweiBrowser/10.0 Chrome/133.0.6943.137", 111));
        assertFalse(MainActivity.needsWebViewUpdate("Vendor/83.0 without engine evidence", 111));
        assertFalse(MainActivity.needsWebViewUpdate(null, 111));
    }

    private String evaluate(String script) throws Exception {
        AtomicReference<String> result = new AtomicReference<>();
        CountDownLatch returned = new CountDownLatch(1);
        instrumentation.runOnMainSync(() -> view.evaluateJavascript(script, value -> {
            result.set(value);
            returned.countDown();
        }));
        assertTrue("WebView did not answer", returned.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
        return result.get();
    }

    private void waitFor(String expression) throws Exception {
        long end = SystemClock.elapsedRealtime() + TimeUnit.SECONDS.toMillis(CALLBACK_TIMEOUT_SECONDS);
        String result;
        do {
            result = evaluate(expression);
            if ("true".equals(result)) return;
            instrumentation.waitForIdleSync();
        } while (SystemClock.elapsedRealtime() < end);
        fail("Page did not show the expected screen: " + result);
    }
}
