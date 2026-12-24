package app.othrys.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.util.Log;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.graphics.Bitmap;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;
import android.app.Instrumentation;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 26)
public class NativeSurfaceTest {
    private static final long CALLBACK_TIMEOUT_SECONDS = 10;
    private static final int MAX_HEADER_LINES = 64;
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private WebView view;
    private final AtomicReference<CountDownLatch> pageFinished = new AtomicReference<>();
    private final AtomicReference<CountDownLatch> surfaceActionHandled = new AtomicReference<>();

    @Test public void updateDownloadSurvivesReloadAndHostRejectsStaleSurfaceTokens() throws Exception {
        Context context = instrumentation.getTargetContext();
        SharedPreferences preferences = context.getSharedPreferences("connection", Context.MODE_PRIVATE);
        String previousServer = preferences.getString("server", null);
        MainActivity activity = null;
        CountDownLatch observerInstalled = new CountDownLatch(1);
        CountDownLatch manifestRequested = new CountDownLatch(1);
        CountDownLatch releaseManifest = new CountDownLatch(1);
        CountDownLatch downloadRequested = new CountDownLatch(1);
        CountDownLatch releaseDownload = new CountDownLatch(1);
        InetAddress loopback = InetAddress.getByName("127.0.0.1");
        try (ServerSocket server = new ServerSocket(0, 0, loopback)) {
            Thread responses = new Thread(() -> serve(server, observerInstalled, manifestRequested, releaseManifest,
                    downloadRequested, releaseDownload));
            responses.start();
            String address = "http://127.0.0.1:" + server.getLocalPort() + "/";
            preferences.edit().putString("server", address).commit();
            activity = (MainActivity) instrumentation.startActivitySync(new Intent(context, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            view = activity.getBridge().getWebView();
            instrumentation.runOnMainSync(() -> {
                WebViewClient navigation = view.getWebViewClient();
                view.setWebViewClient(new WebViewClient() {
                    @Override public void onPageStarted(WebView webView, String url, Bitmap icon) {
                        navigation.onPageStarted(webView, url, icon);
                    }
                    @Override public void onPageFinished(WebView webView, String url) {
                        navigation.onPageFinished(webView, url);
                        CountDownLatch finished = pageFinished.getAndSet(null);
                        if (finished != null) finished.countDown();
                    }
                    @Override public WebResourceResponse shouldInterceptRequest(WebView webView, WebResourceRequest request) {
                        return navigation.shouldInterceptRequest(webView, request);
                    }
                    @Override public boolean shouldOverrideUrlLoading(WebView webView, WebResourceRequest request) {
                        boolean handled = navigation.shouldOverrideUrlLoading(webView, request);
                        if ("othrys".equals(request.getUrl().getScheme()) && "surface".equals(request.getUrl().getHost())) {
                            CountDownLatch action = surfaceActionHandled.getAndSet(null);
                            if (action != null) action.countDown();
                        }
                        return handled;
                    }
                });
            });
            observerInstalled.countDown();
            assertTrue("Update manifest was not requested", manifestRequested.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
            MainActivity running = activity;
            releaseManifest.countDown();
            waitFor("window.othrysNativeSurface?.title === 'Update Othrys'");
            String oldToken = surfaceToken();
            navigate("download", oldToken);
            assertTrue("Update download was not requested", downloadRequested.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
            waitFor("window.othrysNativeSurface?.title === 'Updating Othrys'");
            evaluate("window.beforeReload = true");
            loadPage(view::reload);
            waitFor("window.beforeReload === undefined && document.readyState === 'complete' && window.othrysNativeSurface === null");
            instrumentation.runOnMainSync(() -> running.showNativeError("Could not paste the image."));
            waitFor("window.othrysNativeSurface?.message === 'Could not paste the image.'");
            releaseDownload.countDown();
            waitFor("window.othrysNativeSurface?.title === 'Update failed'");
            String failureToken = surfaceToken();
            instrumentation.runOnMainSync(() -> running.showNativeError("No browser is available to open this link."));
            assertEquals(failureToken, surfaceToken());
            navigate("dismiss", oldToken);
            assertEquals(failureToken, surfaceToken());
            navigate("download", failureToken);
            assertEquals(failureToken, surfaceToken());
            navigate("dismiss", failureToken);
            waitFor("window.othrysNativeSurface?.message === 'Could not paste the image.'");
            navigate("dismiss", surfaceToken());
            waitFor("window.othrysNativeSurface?.message === 'No browser is available to open this link.'");
            navigate("dismiss", surfaceToken());
            waitFor("window.othrysNativeSurface === null");
            evaluate("history.pushState({ floatingCard: 'task' }, '')");
            instrumentation.runOnMainSync(() -> running.getOnBackPressedDispatcher().onBackPressed());
            waitFor("history.state === null && location.origin !== 'https://localhost'");
            instrumentation.runOnMainSync(() -> running.showNativeError("Error before Back"));
            waitFor("window.othrysNativeSurface?.message === 'Error before Back'");
            loadPage(() -> running.getOnBackPressedDispatcher().onBackPressed());
            waitFor("location.origin === 'https://localhost'");
        } finally {
            observerInstalled.countDown();
            releaseManifest.countDown();
            releaseDownload.countDown();
            if (activity != null) {
                MainActivity running = activity;
                instrumentation.runOnMainSync(running::finish);
            }
            if (previousServer == null) preferences.edit().remove("server").commit();
            else preferences.edit().putString("server", previousServer).commit();
        }
    }

    private void loadPage(Runnable navigation) throws Exception {
        CountDownLatch finished = new CountDownLatch(1);
        pageFinished.set(finished);
        instrumentation.runOnMainSync(navigation);
        assertTrue("Page navigation did not finish", finished.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
    }

    private String surfaceToken() throws Exception {
        return new org.json.JSONTokener(evaluate("window.othrysNativeSurface.token")).nextValue().toString();
    }

    private void navigate(String action, String token) throws Exception {
        CountDownLatch handled = new CountDownLatch(1);
        surfaceActionHandled.set(handled);
        evaluate("location.href='othrys://surface?action=" + action + "&token=" + token + "'");
        assertTrue("Surface navigation did not reach the host", handled.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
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
        }
        fail("Page did not reach: " + expression + "; surface: " + evaluate("window.othrysNativeSurface"));
    }

    private void serve(ServerSocket server, CountDownLatch observerInstalled, CountDownLatch manifestRequested,
                       CountDownLatch releaseManifest, CountDownLatch downloadRequested, CountDownLatch releaseDownload) {
        try {
            if (!observerInstalled.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS)) {
                throw new IllegalStateException("WebView observer was not installed");
            }
            while (!server.isClosed()) {
                Socket socket = server.accept();
                new Thread(() -> respond(socket, manifestRequested, releaseManifest, downloadRequested,
                        releaseDownload)).start();
            }
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(error);
        } catch (java.io.IOException error) {
            if (!server.isClosed()) throw new IllegalStateException(error);
        }
    }

    private void respond(Socket socket, CountDownLatch manifestRequested, CountDownLatch releaseManifest,
                         CountDownLatch downloadRequested, CountDownLatch releaseDownload) {
        try (Socket connection = socket) {
            connection.setSoTimeout((int) TimeUnit.SECONDS.toMillis(CALLBACK_TIMEOUT_SECONDS));
            BufferedReader request = new BufferedReader(new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8));
            String first = request.readLine();
            for (int header = 0; header < MAX_HEADER_LINES; header++) {
                String line = request.readLine();
                if (line == null || line.isEmpty()) break;
            }
            String checksum = "0000000000000000000000000000000000000000000000000000000000000000";
            boolean manifest = first != null && first.startsWith("GET /android-update HTTP/");
            boolean download = first != null && first.startsWith("GET /android-update/");
            if (manifest) holdResponse(manifestRequested, releaseManifest, "Update manifest was not released");
            if (download) holdResponse(downloadRequested, releaseDownload, "Update download was not released");
            String body = manifest
                    ? "{\"versionCode\":2000000000,\"versionName\":\"trial\",\"sha256\":\"" + checksum
                      + "\",\"apk\":\"2000000000-" + checksum + ".apk\"}"
                    : "<html><title>Scratch Othrys</title></html>";
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            connection.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Length: " + bytes.length
                    + "\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8));
            connection.getOutputStream().write(bytes);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(error);
        } catch (java.io.IOException droppedConnection) {
            Log.d("OthrysTest", "A client dropped a scratch server connection", droppedConnection);
        }
    }

    private void holdResponse(CountDownLatch requested, CountDownLatch release, String failure) throws InterruptedException {
        requested.countDown();
        if (!release.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS)) throw new IllegalStateException(failure);
    }
}
