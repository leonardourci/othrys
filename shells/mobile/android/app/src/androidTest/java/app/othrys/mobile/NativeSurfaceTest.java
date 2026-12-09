package app.othrys.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import android.app.Instrumentation;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class NativeSurfaceTest {
    private static final long CALLBACK_TIMEOUT_SECONDS = 10;
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private WebView view;

    @Test public void updateActionsRejectStaleTokensAndDismissErrorsInTheHost() throws Exception {
        Context context = instrumentation.getTargetContext();
        SharedPreferences preferences = context.getSharedPreferences("connection", Context.MODE_PRIVATE);
        String previousServer = preferences.getString("server", null);
        MainActivity activity = null;
        try (ServerSocket server = new ServerSocket(0)) {
            Thread responses = new Thread(() -> serve(server));
            responses.start();
            String address = "http://127.0.0.1:" + server.getLocalPort() + "/";
            preferences.edit().putString("server", address).commit();
            activity = (MainActivity) instrumentation.startActivitySync(new Intent(context, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            view = activity.getBridge().getWebView();
            waitFor("window.othrysNativeSurface?.title === 'Update Othrys'");
            String oldToken = surfaceToken();
            navigate("download", oldToken);
            waitFor("window.othrysNativeSurface?.title === 'Update failed'");
            String failureToken = surfaceToken();
            navigate("dismiss", oldToken);
            assertEquals(failureToken, surfaceToken());
            navigate("dismiss", failureToken);
            waitFor("window.othrysNativeSurface === null");
            MainActivity running = activity;
            instrumentation.runOnMainSync(() -> running.showNativeError("Could not paste the image."));
            waitFor("window.othrysNativeSurface?.message === 'Could not paste the image.'");
            String errorToken = surfaceToken();
            navigate("dismiss", errorToken);
            waitFor("window.othrysNativeSurface === null");
            evaluate("window.beforeReload = true");
            instrumentation.runOnMainSync(view::reload);
            waitFor("window.beforeReload === undefined && document.readyState === 'complete' && window.othrysNativeSurface === null");
            assertEquals("null", evaluate("window.othrysNativeSurface"));
            instrumentation.runOnMainSync(() -> running.getOnBackPressedDispatcher().onBackPressed());
            waitFor("location.origin === 'https://localhost'");
        } finally {
            if (activity != null) {
                MainActivity running = activity;
                instrumentation.runOnMainSync(running::finish);
            }
            if (previousServer == null) preferences.edit().remove("server").commit();
            else preferences.edit().putString("server", previousServer).commit();
        }
    }

    private String surfaceToken() throws Exception {
        return new org.json.JSONTokener(evaluate("window.othrysNativeSurface.token")).nextValue().toString();
    }

    private void navigate(String action, String token) throws Exception {
        evaluate("location.href='othrys://surface?action=" + action + "&token=" + token + "'");
        instrumentation.waitForIdleSync();
    }

    private String evaluate(String script) throws Exception {
        CountDownLatch completed = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> view.evaluateJavascript(script, value -> {
            result.set(value);
            completed.countDown();
        }));
        assertTrue("JavaScript callback did not finish", completed.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
        return result.get();
    }

    private void waitFor(String expression) throws Exception {
        long deadline = SystemClock.uptimeMillis() + TimeUnit.SECONDS.toMillis(CALLBACK_TIMEOUT_SECONDS);
        while (SystemClock.uptimeMillis() < deadline) {
            if ("true".equals(evaluate(expression))) return;
            Thread.sleep(20);
        }
        fail("Page did not reach: " + expression + "; surface: " + evaluate("window.othrysNativeSurface"));
    }

    private void serve(ServerSocket server) {
        try {
            while (!server.isClosed()) {
                try (Socket socket = server.accept()) {
                    socket.setSoTimeout((int) TimeUnit.SECONDS.toMillis(CALLBACK_TIMEOUT_SECONDS));
                    BufferedReader request = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
                    String first = request.readLine();
                    for (int header = 0; header < 64; header++) {
                        String line = request.readLine();
                        if (line == null || line.isEmpty()) break;
                    }
                    String checksum = "0000000000000000000000000000000000000000000000000000000000000000";
                    String body = first != null && first.startsWith("GET /android-update HTTP/")
                            ? "{\"versionCode\":2000000000,\"versionName\":\"trial\",\"sha256\":\"" + checksum
                              + "\",\"apk\":\"2000000000-" + checksum + ".apk\"}"
                            : "<html><title>Scratch Othrys</title></html>";
                    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                    socket.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Length: " + bytes.length
                            + "\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                    socket.getOutputStream().write(bytes);
                }
            }
        } catch (java.io.IOException error) {
            if (!server.isClosed()) throw new IllegalStateException(error);
        }
    }
}
