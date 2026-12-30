package app.othrys.mobile;

import android.app.Instrumentation;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.inputmethod.InputContentInfo;
import android.view.MotionEvent;
import android.os.SystemClock;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.webkit.WebView;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebViewClient;
import androidx.core.view.inputmethod.EditorInfoCompat;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

@RunWith(AndroidJUnit4.class)
public class ImagePasteTest {
    private static final long CALLBACK_TIMEOUT_SECONDS = 10;
    private static final String SERVER_URL = "http://127.0.0.1:4799/";
    private static final String EDITOR = """
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <div style="min-height:100px" contenteditable="plaintext-only" id="composer">Text</div>
            <script>
              const composer = document.getElementById('composer');
              composer.addEventListener('paste', async event => {
                const files = [...event.clipboardData.files];
                if (!files.length) return;
                event.preventDefault();
                window.pastedImageTypes ??= [];
                window.pastedImageTypes.push(...files.map(file => file.type));
                window.pastedImageSizes ??= [];
                window.pastedImageSizes.push(...files.map(file => file.size));
                if (files[0].type === 'image/x-png') return;
                window.pastedText = event.clipboardData.getData('text/plain');
                const signature = await files[0].slice(0, 8).arrayBuffer();
                window.imageSignature = [...new Uint8Array(signature)];
                document.title = 'Image received';
              });
            </script>
            """;
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private final CountDownLatch imageReceived = new CountDownLatch(1);
    private MainActivity activity;
    private WebView view;
    private SharedPreferences preferences;
    private String previousServer;
    private WebViewClient navigationClient;
    private final Uri image = Uri.parse("content://app.othrys.mobile.test.images/paste.png");

    @Before public void openEditor() throws Exception {
        Context context = instrumentation.getTargetContext();
        preferences = context.getSharedPreferences("connection", Context.MODE_PRIVATE);
        previousServer = preferences.getString("server", null);
        preferences.edit().putString("server", SERVER_URL).commit();
        activity = (MainActivity) instrumentation.startActivitySync(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        view = activity.getBridge().getWebView();
        awaitTrue("The app must show its connection page, since no server answers",
                "location.origin === 'https://localhost' && document.readyState === 'complete'");
        if (Build.VERSION.SDK_INT >= 26) {
            instrumentation.runOnMainSync(() -> navigationClient = view.getWebViewClient());
        }
        loadEditor(SERVER_URL);
        assertEquals("\"undefined\"", evaluate("typeof androidBridge"));
    }

    private void loadEditor(String page) throws Exception {
        CountDownLatch loaded = new CountDownLatch(1);
        instrumentation.runOnMainSync(() -> {
            view.setWebChromeClient(new WebChromeClient() {
                @Override public void onReceivedTitle(WebView webView, String title) {
                    if ("Image received".equals(title)) imageReceived.countDown();
                }
            });
            view.setWebViewClient(new WebViewClient() {
                @Override public void onPageStarted(WebView webView, String url, Bitmap icon) {
                    if (navigationClient != null) navigationClient.onPageStarted(webView, url, icon);
                }

                @Override public WebResourceResponse shouldInterceptRequest(WebView webView, WebResourceRequest request) {
                    if (!request.isForMainFrame()) return null;
                    return new WebResourceResponse("text/html", "UTF-8", new ByteArrayInputStream(EDITOR.getBytes(StandardCharsets.UTF_8)));
                }

                @Override public void onPageFinished(WebView webView, String url) {
                    webView.evaluateJavascript("!!document.getElementById('composer')", ready -> {
                    if ("true".equals(ready)) loaded.countDown();
                    });
                }
            });
            view.loadUrl(page);
        });
        assertTrue("Editor loaded", loaded.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
        int[] location = new int[2];
        instrumentation.runOnMainSync(() -> view.getLocationOnScreen(location));
        long down = SystemClock.uptimeMillis();
        instrumentation.sendPointerSync(MotionEvent.obtain(down, down, MotionEvent.ACTION_DOWN, location[0] + 60, location[1] + 60, 0));
        instrumentation.sendPointerSync(MotionEvent.obtain(down, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, location[0] + 60, location[1] + 60, 0));
        evaluate("composer.focus();getSelection().selectAllChildren(composer);true");
        instrumentation.waitForIdleSync();
        assertEquals("\"" + page + "\"", evaluate("location.href"));
    }

    @After public void closeEditor() {
        if (preferences != null) preferences.edit().putString("server", previousServer).commit();
        if (activity != null) instrumentation.runOnMainSync(() -> activity.finish());
    }

    @Test public void keyboardCommitContentAttachesAnImageWithoutABridge() throws Exception {
        assumeTrue(Build.VERSION.SDK_INT >= 25);
        InputConnection previousConnection = createImageConnection();
        if (Build.VERSION.SDK_INT >= 26) loadEditor(SERVER_URL);
        InputConnection connection = Build.VERSION.SDK_INT >= 26 ? createImageConnection() : previousConnection;
        CountDownLatch committed = new CountDownLatch(1);
        AtomicReference<Throwable> failure = new AtomicReference<>();
        new Thread(() -> {
            try {
                if (Build.VERSION.SDK_INT >= 26) {
                    Uri previousImage = image.buildUpon().appendQueryParameter("type", "image/x-png").build();
                    previousConnection.commitContent(new InputContentInfo(previousImage,
                            new ClipDescription("image", new String[]{"image/x-png"}), null), 0, null);
                }
                Uri oversizedImage = image.buildUpon().appendPath("oversized.png").build();
                assertTrue(connection.commitContent(new InputContentInfo(oversizedImage,
                        new ClipDescription("image", new String[]{"image/x-png"}), null), 0, null));
                assertTrue(connection.commitContent(new InputContentInfo(image,
                        new ClipDescription("image", new String[]{"image/png"}), null), 0, null));
            } catch (Throwable error) {
                failure.set(error);
            } finally {
                committed.countDown();
            }
        }, "Keyboard input").start();
        assertTrue("Keyboard commit returned", committed.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
        assertNull("Keyboard callbacks must not access WebView off its UI thread: " + failure.get(), failure.get());
        awaitImage();
    }

    private InputConnection createImageConnection() {
        AtomicReference<InputConnection> connection = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> {
            EditorInfo editor = new EditorInfo();
            connection.set(view.onCreateInputConnection(editor));
            assertNotNull(connection.get());
            assertTrue("Keyboard must be offered image input", Arrays.asList(EditorInfoCompat.getContentMimeTypes(editor)).contains("image/*"));
        });
        return connection.get();
    }

    @Test public void keyboardImagesAreOfferedOnlyOnTheSavedOrigin() throws Exception {
        assumeTrue(Build.VERSION.SDK_INT >= 25);
        loadEditor("http://127.0.0.1:4800/");
        instrumentation.runOnMainSync(() -> {
            EditorInfo editor = new EditorInfo();
            assertNotNull(view.onCreateInputConnection(editor));
            assertFalse(Arrays.asList(EditorInfoCompat.getContentMimeTypes(editor)).contains("image/*"));
        });
    }

    @Test public void clipboardPasteAddsAnImageFromTheFloatingMenu() throws Exception {
        assumeTrue(Build.VERSION.SDK_INT >= 28);
        pasteFromTheFloatingMenu(ClipData.newUri(activity.getContentResolver(), "Image", image));
        awaitImage();
    }

    @Test public void pastingSeveralImagesKeepsLargeOnesAndLeavesOutOneThatCannotBeRead() throws Exception {
        assumeTrue(Build.VERSION.SDK_INT >= 28);
        ClipData clip = ClipData.newUri(activity.getContentResolver(), "Images", image.buildUpon().path("missing.png").build());
        clip.addItem(new ClipData.Item(image.buildUpon().path("camera.png").build()));
        clip.addItem(new ClipData.Item(image));
        pasteFromTheFloatingMenu(clip);
        awaitTrue("Two of the three images must arrive", "window.pastedImageSizes?.length === 2");
        assertEquals("8388608", evaluate("window.pastedImageSizes?.[0] ?? 0"));
        assertEquals("true", evaluate("window.pastedImageSizes?.[1] > 0"));
    }

    @Test public void aSelectionMenuThatOpensAfterTheAppClosedDoesNotCrash() throws Exception {
        instrumentation.runOnMainSync(activity::finish);
        long deadline = SystemClock.uptimeMillis() + TimeUnit.SECONDS.toMillis(CALLBACK_TIMEOUT_SECONDS);
        while (view.isAttachedToWindow()) {
            assertTrue("The closed app must leave its window", SystemClock.uptimeMillis() < deadline);
            SystemClock.sleep(100);
        }
        AtomicReference<ActionMode> menu = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> menu.set(view.startActionMode(menuCallback(), ActionMode.TYPE_FLOATING)));
        assertNull(menu.get());
    }

    private static ActionMode.Callback menuCallback() {
        return new ActionMode.Callback2() {
            @Override public boolean onCreateActionMode(ActionMode mode, Menu menu) { return true; }
            @Override public boolean onPrepareActionMode(ActionMode mode, Menu menu) { return false; }
            @Override public boolean onActionItemClicked(ActionMode mode, MenuItem item) { return false; }
            @Override public void onDestroyActionMode(ActionMode mode) {}
        };
    }

    private void pasteFromTheFloatingMenu(ClipData clip) throws Exception {
        evaluate("composer.textContent = ''; composer.focus(); true");
        instrumentation.runOnMainSync(() -> {
            ClipboardManager clipboard = activity.getSystemService(ClipboardManager.class);
            ClipData previousClip = clipboard.getPrimaryClip();
            clipboard.setPrimaryClip(clip);
            try {
                ActionMode mode = view.startActionMode(menuCallback(), ActionMode.TYPE_FLOATING);
                assertNotNull(mode);
                try {
                    clipboard.setPrimaryClip(ClipData.newPlainText("Text", "Keep text paste with WebView"));
                    mode.invalidate();
                    assertNull(mode.getMenu().findItem(android.R.id.paste));
                    clipboard.setPrimaryClip(clip);
                    mode.invalidate();
                    assertTrue(mode.getMenu().performIdentifierAction(android.R.id.paste, 0));
                } finally {
                    mode.finish();
                }
            } finally {
                if (previousClip == null) clipboard.clearPrimaryClip();
                else clipboard.setPrimaryClip(previousClip);
            }
        });
    }

    private void awaitImage() throws Exception {
        assertTrue("Native image reached the editor", imageReceived.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
        assertEquals("[\"image/png\"]", evaluate("pastedImageTypes"));
        assertEquals("[137,80,78,71,13,10,26,10]", evaluate("imageSignature"));
        assertEquals("\"\"", evaluate("pastedText"));
    }

    private void awaitTrue(String failure, String condition) throws Exception {
        long deadline = SystemClock.uptimeMillis() + TimeUnit.SECONDS.toMillis(CALLBACK_TIMEOUT_SECONDS);
        while (!"true".equals(evaluate(condition))) {
            assertTrue(failure + ", at " + evaluate("location.href"), SystemClock.uptimeMillis() < deadline);
            SystemClock.sleep(100);
        }
    }

    private String evaluate(String script) throws Exception {
        CountDownLatch complete = new CountDownLatch(1);
        AtomicReference<String> value = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> view.evaluateJavascript(script, result -> { value.set(result); complete.countDown(); }));
        assertTrue("JavaScript completed", complete.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
        return value.get();
    }
}
