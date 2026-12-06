package app.othrys.mobile;

import android.app.Instrumentation;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.MotionEvent;
import android.os.SystemClock;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputContentInfo;
import android.webkit.WebView;
import android.webkit.WebChromeClient;
import android.webkit.WebViewClient;
import androidx.core.view.inputmethod.EditorInfoCompat;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.util.Arrays;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class ImagePasteTest {
    private static final long CALLBACK_TIMEOUT_SECONDS = 10;
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private final CountDownLatch imageReceived = new CountDownLatch(1);
    private MainActivity activity;
    private WebView view;
    private String previousServer;
    private final Uri image = Uri.parse("content://app.othrys.mobile.test.images/paste.png");

    @Before public void openEditor() throws Exception {
        Context context = instrumentation.getTargetContext();
        previousServer = context.getSharedPreferences("connection", Context.MODE_PRIVATE).getString("server", null);
        context.getSharedPreferences("connection", Context.MODE_PRIVATE).edit().putString("server", "http://127.0.0.1:4799").commit();
        activity = (MainActivity) instrumentation.startActivitySync(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        view = activity.getBridge().getWebView();
        CountDownLatch loaded = new CountDownLatch(1);
        instrumentation.runOnMainSync(() -> {
            view.setWebChromeClient(new WebChromeClient() {
                @Override public void onReceivedTitle(WebView webView, String title) {
                    if ("Image received".equals(title)) imageReceived.countDown();
                }
            });
            view.setWebViewClient(new WebViewClient() {
                @Override public void onPageFinished(WebView webView, String url) {
                    webView.evaluateJavascript("!!document.getElementById('composer')", ready -> {
                        if (ready.equals("true")) loaded.countDown();
                    });
                }
            });
            view.loadDataWithBaseURL("http://127.0.0.1:4799/", """
                    <meta name="viewport" content="width=device-width,initial-scale=1">
                    <div style="min-height:100px" contenteditable="plaintext-only" id="composer">Text</div>
                    <script>
                      const composer = document.getElementById('composer');
                      composer.addEventListener('paste', event => {
                        const files = [...event.clipboardData.files];
                        if (!files.length) return;
                        event.preventDefault();
                        window.images = files.map(file => ({ type: file.type, size: file.size }));
                        document.title = 'Image received';
                      });
                    </script>
                    """, "text/html", "UTF-8", "http://127.0.0.1:4799/");
        });
        assertTrue("Editor loaded", loaded.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
        int[] location = new int[2];
        instrumentation.runOnMainSync(() -> view.getLocationOnScreen(location));
        long down = SystemClock.uptimeMillis();
        instrumentation.sendPointerSync(MotionEvent.obtain(down, down, MotionEvent.ACTION_DOWN, location[0] + 60, location[1] + 60, 0));
        instrumentation.sendPointerSync(MotionEvent.obtain(down, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, location[0] + 60, location[1] + 60, 0));
        evaluate("composer.focus();getSelection().selectAllChildren(composer);true");
        instrumentation.waitForIdleSync();
        assertEquals("\"http://127.0.0.1:4799/\"", evaluate("location.href"));
    }

    @After public void closeEditor() {
        if (activity == null) return;
        activity.getSharedPreferences("connection", Context.MODE_PRIVATE).edit().putString("server", previousServer).commit();
        instrumentation.runOnMainSync(() -> activity.finish());
    }

    @Test public void keyboardCommitContentAttachesAnImageWithoutABridge() throws Exception {
        if (Build.VERSION.SDK_INT < 25) return;
        instrumentation.runOnMainSync(() -> {
            EditorInfo editor = new EditorInfo();
            InputConnection connection = view.onCreateInputConnection(editor);
            assertNotNull(connection);
            assertTrue("Keyboard must be offered image input", Arrays.asList(EditorInfoCompat.getContentMimeTypes(editor)).contains("image/*"));
            assertTrue(connection.commitContent(new InputContentInfo(image, new ClipDescription("image", new String[]{"image/png"}), null), 0, null));
        });
        awaitImage();
        assertEquals("\"undefined\"", evaluate("typeof androidBridge"));
    }

    @Test public void pasteMenuAttachesAnImageFromTheSystemClipboard() throws Exception {
        instrumentation.runOnMainSync(() -> {
            ClipboardManager clipboard = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
            clipboard.setPrimaryClip(ClipData.newUri(activity.getContentResolver(), "image", image));
            ActionMode mode = view.startActionMode(new ActionMode.Callback() {
                @Override public boolean onCreateActionMode(ActionMode mode, Menu menu) { return true; }
                @Override public boolean onPrepareActionMode(ActionMode mode, Menu menu) { return true; }
                @Override public boolean onActionItemClicked(ActionMode mode, MenuItem item) { return false; }
                @Override public void onDestroyActionMode(ActionMode mode) {}
            }, ActionMode.TYPE_FLOATING);
            assertNotNull(mode);
            assertTrue("Image paste is offered", mode.getMenu().performIdentifierAction(android.R.id.paste, 0));
        });
        awaitImage();
    }

    private void awaitImage() throws Exception {
        assertTrue("Native image reached the editor", imageReceived.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
        assertEquals("1", evaluate("images.length"));
        assertEquals("\"image/png\"", evaluate("images[0].type"));
        assertEquals("true", evaluate("images[0].size > 0"));
    }

    private String evaluate(String script) throws Exception {
        CountDownLatch complete = new CountDownLatch(1);
        AtomicReference<String> value = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> view.evaluateJavascript(script, result -> { value.set(result); complete.countDown(); }));
        assertTrue("JavaScript completed", complete.await(CALLBACK_TIMEOUT_SECONDS, TimeUnit.SECONDS));
        return value.get();
    }
}
