package app.othrys.mobile;

import android.Manifest;
import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.webkit.WebView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class MicrophoneTest {
    private static final long CALLBACK_TIMEOUT_SECONDS = 10;
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();

    @Test public void grantedMicrophoneProducesRecordedAudioWithoutTheJavascriptBridge() throws Exception {
        Context context = instrumentation.getTargetContext();
        instrumentation.getUiAutomation().grantRuntimePermission(context.getPackageName(), Manifest.permission.RECORD_AUDIO);
        SharedPreferences preferences = context.getSharedPreferences("connection", Context.MODE_PRIVATE);
        String previousServer = preferences.getString("server", null);
        preferences.edit().remove("server").commit();
        MainActivity activity = (MainActivity) instrumentation.startActivitySync(new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        try {
            WebView view = activity.getBridge().getWebView();
            long pageEnd = android.os.SystemClock.uptimeMillis() + TimeUnit.SECONDS.toMillis(CALLBACK_TIMEOUT_SECONDS);
            AtomicReference<String> ready = new AtomicReference<>();
            while (android.os.SystemClock.uptimeMillis() < pageEnd) {
                CountDownLatch checked = new CountDownLatch(1);
                instrumentation.runOnMainSync(() -> view.evaluateJavascript(
                        "location.href.startsWith('https://localhost/') && document.readyState === 'complete'", value -> {
                    ready.set(value);
                    checked.countDown();
                }));
                assertTrue("Connection page callback", checked.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
                if ("true".equals(ready.get())) break;
                android.os.SystemClock.sleep(50);
            }
            assertEquals("Connection page loaded", "true", ready.get());
            CountDownLatch recorded = new CountDownLatch(1);
            AtomicReference<String> result = new AtomicReference<>();
            instrumentation.runOnMainSync(() -> view.evaluateJavascript("""
                (async () => {
                  try {
                    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                    const recorder = new MediaRecorder(stream);
                    recorder.ondataavailable = event => {
                      if (event.data.size > 0 && !window.microphoneTest) {
                        window.microphoneTest = { bytes: event.data.size, bridge: typeof androidBridge };
                        recorder.stop();
                        stream.getTracks().forEach(track => track.stop());
                      }
                    };
                    recorder.start(100);
                  } catch (error) {
                    window.microphoneTest = { error: error.name };
                  }
                })();
                """, null));
            long end = android.os.SystemClock.uptimeMillis() + TimeUnit.SECONDS.toMillis(CALLBACK_TIMEOUT_SECONDS);
            while (android.os.SystemClock.uptimeMillis() < end) {
                CountDownLatch evaluated = new CountDownLatch(1);
                instrumentation.runOnMainSync(() -> view.evaluateJavascript("JSON.stringify(window.microphoneTest || null)", value -> {
                    result.set(value);
                    evaluated.countDown();
                }));
                assertTrue("Microphone result callback", evaluated.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
                if (!"\"null\"".equals(result.get())) {
                    recorded.countDown();
                    break;
                }
                android.os.SystemClock.sleep(50);
            }
            assertEquals("Recording completed: " + result.get(), 0, recorded.getCount());
            String json = new org.json.JSONTokener(result.get()).nextValue().toString();
            org.json.JSONObject audio = new org.json.JSONObject(json);
            assertFalse("Audio capture failed: " + audio, audio.has("error"));
            assertTrue("The recorder produced audio bytes", audio.getInt("bytes") > 0);
            assertEquals("undefined", audio.getString("bridge"));
        } finally {
            instrumentation.runOnMainSync(activity::finish);
            SharedPreferences.Editor edit = preferences.edit();
            if (previousServer == null) edit.remove("server"); else edit.putString("server", previousServer);
            edit.commit();
        }
    }
}
