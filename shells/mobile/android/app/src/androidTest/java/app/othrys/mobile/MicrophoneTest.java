package app.othrys.mobile;

import android.Manifest;
import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import com.getcapacitor.WebViewListener;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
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
        try {
            MainActivity activity = (MainActivity) instrumentation.startActivitySync(new Intent(context, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            try {
                assertMicrophoneRecording(activity);
            } finally {
                instrumentation.runOnMainSync(activity::finish);
            }
        } finally {
            SharedPreferences.Editor edit = preferences.edit();
            if (previousServer == null) {
                edit.remove("server");
            } else {
                edit.putString("server", previousServer);
            }
            edit.commit();
        }
    }

    private void assertMicrophoneRecording(MainActivity activity) throws Exception {
        WebView view = activity.getBridge().getWebView();
        String page = "https://localhost/index.html?microphone-test=1";
        CountDownLatch loaded = new CountDownLatch(1);
        WebViewListener listener = new WebViewListener() {
            @Override public void onPageLoaded(WebView webView) {
                if (page.equals(webView.getUrl())) loaded.countDown();
            }
        };
        instrumentation.runOnMainSync(() -> {
            activity.getBridge().addWebViewListener(listener);
            view.loadUrl(page);
        });
        try {
            assertTrue("Connection page loaded", loaded.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
        } finally {
            instrumentation.runOnMainSync(() -> activity.getBridge().removeWebViewListener(listener));
        }

        CountDownLatch recorded = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        AtomicReference<WebMessagePort> resultPort = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> {
            WebMessagePort[] channel = view.createWebMessageChannel();
            resultPort.set(channel[0]);
            channel[0].setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                @Override public void onMessage(WebMessagePort port, WebMessage message) {
                    result.set(message.getData());
                    recorded.countDown();
                }
            });
            view.evaluateJavascript("""
                window.addEventListener('message', async event => {
                  if (event.data !== 'microphone-test' || !event.ports[0]) return;
                  const port = event.ports[0];
                  try {
                    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                    const recorder = new MediaRecorder(stream);
                    const stopTracks = () => stream.getTracks().forEach(track => track.stop());
                    recorder.onstop = stopTracks;
                    recorder.onerror = event => {
                      stopTracks();
                      port.postMessage(JSON.stringify({ error: event.error.name }));
                    };
                    recorder.ondataavailable = event => {
                      if (event.data.size === 0 || recorder.state !== 'recording') return;
                      port.postMessage(JSON.stringify({ bytes: event.data.size, bridge: typeof androidBridge }));
                      recorder.stop();
                    };
                    recorder.start(100);
                  } catch (error) {
                    port.postMessage(JSON.stringify({ error: error.name }));
                  }
                });
                """, ignored -> view.postWebMessage(new WebMessage("microphone-test",
                        new WebMessagePort[] { channel[1] }), Uri.parse("https://localhost")));
        });
        try {
            assertTrue("Recording completed", recorded.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
            JSONObject audio = new JSONObject(result.get());
            assertFalse("Audio capture failed: " + audio, audio.has("error"));
            assertTrue("The recorder produced audio bytes", audio.getInt("bytes") > 0);
            assertEquals("undefined", audio.getString("bridge"));
        } finally {
            instrumentation.runOnMainSync(() -> resultPort.get().close());
        }
    }
}
