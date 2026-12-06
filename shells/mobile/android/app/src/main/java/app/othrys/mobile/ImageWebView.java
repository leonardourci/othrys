package app.othrys.mobile;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.net.Uri;
import android.util.AttributeSet;
import android.util.Base64;
import android.util.Log;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.widget.Toast;
import androidx.core.view.ContentInfoCompat;
import androidx.core.view.ViewCompat;
import androidx.core.view.inputmethod.EditorInfoCompat;
import androidx.core.view.inputmethod.InputConnectionCompat;
import com.getcapacitor.CapacitorWebView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;

public final class ImageWebView extends CapacitorWebView {
    private static final int MAX_IMAGE_BYTES = 5 * 1024 * 1024 * 3 / 4;
    private final ExecutorService reader = Executors.newSingleThreadExecutor();
    private BooleanSupplier allowed = () -> false;

    public ImageWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
        ViewCompat.setOnReceiveContentListener(this, new String[]{"image/*"}, (view, content) -> {
            if (!allowed.getAsBoolean()) return content;
            android.util.Pair<ContentInfoCompat, ContentInfoCompat> parts = content.partition(item -> isImage(item.getUri()));
            if (parts.first != null) paste(parts.first.getClip());
            return parts.second;
        });
    }

    void allowImagePaste(BooleanSupplier allowed) {
        this.allowed = allowed;
    }

    @Override public InputConnection onCreateInputConnection(EditorInfo editor) {
        InputConnection connection = super.onCreateInputConnection(editor);
        if (connection == null || !allowed.getAsBoolean()) return connection;
        EditorInfoCompat.setContentMimeTypes(editor, new String[]{"image/*"});
        return InputConnectionCompat.createWrapper(this, connection, editor);
    }

    private boolean isImage(Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme())) return false;
        try {
            String type = getContext().getContentResolver().getType(uri);
            return type != null && type.startsWith("image/");
        } catch (SecurityException error) {
            Log.w("OthrysPaste", "Image clipboard permission is unavailable", error);
            return false;
        }
    }

    private ClipData clipboardImage() {
        if (!allowed.getAsBoolean()) return null;
        ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
        ClipData clip = clipboard.getPrimaryClip();
        if (clip == null) return null;
        for (int index = 0; index < clip.getItemCount(); index++) {
            if (isImage(clip.getItemAt(index).getUri())) return clip;
        }
        return null;
    }

    @Override public ActionMode startActionMode(ActionMode.Callback callback, int type) {
        return super.startActionMode(new ActionMode.Callback2() {
            @Override public boolean onCreateActionMode(ActionMode mode, Menu menu) {
                boolean created = callback.onCreateActionMode(mode, menu);
                addPaste(menu);
                return created;
            }
            @Override public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
                boolean changed = callback.onPrepareActionMode(mode, menu);
                addPaste(menu);
                return changed;
            }
            @Override public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                ClipData clip = clipboardImage();
                if (item.getItemId() == android.R.id.paste && clip != null) {
                    paste(clip);
                    mode.finish();
                    return true;
                }
                return callback.onActionItemClicked(mode, item);
            }
            @Override public void onDestroyActionMode(ActionMode mode) { callback.onDestroyActionMode(mode); }
            @Override public void onGetContentRect(ActionMode mode, android.view.View view, android.graphics.Rect rect) {
                if (callback instanceof ActionMode.Callback2) ((ActionMode.Callback2) callback).onGetContentRect(mode, view, rect);
                else super.onGetContentRect(mode, view, rect);
            }
        }, type);
    }

    private void addPaste(Menu menu) {
        if (clipboardImage() != null && menu.findItem(android.R.id.paste) == null) {
            menu.add(Menu.NONE, android.R.id.paste, Menu.NONE, android.R.string.paste).setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM);
        }
    }

    private void paste(ClipData clip) {
        String page = getUrl();
        List<InputStream> streams = new ArrayList<>();
        List<String> types = new ArrayList<>();
        try {
            for (int index = 0; index < clip.getItemCount(); index++) {
                Uri uri = clip.getItemAt(index).getUri();
                if (!isImage(uri)) continue;
                InputStream input = getContext().getContentResolver().openInputStream(uri);
                if (input == null) throw new Exception("Image is unavailable");
                streams.add(input);
                types.add(getContext().getContentResolver().getType(uri));
            }
        } catch (Exception error) {
            closeStreams(streams);
            failed(error);
            return;
        }
        reader.execute(() -> {
            try {
                JSONArray images = new JSONArray();
                for (int index = 0; index < streams.size(); index++) {
                    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                    byte[] buffer = new byte[8192];
                    int count;
                    while ((count = streams.get(index).read(buffer)) != -1) {
                        if (bytes.size() + count > MAX_IMAGE_BYTES) throw new Exception("Image is over 3.75 MB");
                        bytes.write(buffer, 0, count);
                    }
                    images.put(new JSONObject().put("type", types.get(index)).put("bytes", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)));
                }
                post(() -> {
                    if (!allowed.getAsBoolean() || !java.util.Objects.equals(page, getUrl())) return;
                    String script = "(()=>{const target=document.activeElement;if(!target?.isContentEditable)return false;"
                            + "const clipboard=new DataTransfer();for(const image of " + images.toString() + "){"
                            + "const bytes=Uint8Array.from(atob(image.bytes),c=>c.charCodeAt(0));"
                            + "clipboard.items.add(new File([bytes],'Pasted image',{type:image.type}));}"
                            + "return !target.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clipboard,bubbles:true,cancelable:true}));})()";
                    evaluateJavascript(script, accepted -> {
                        if (!"true".equals(accepted)) Toast.makeText(getContext(), "Tap a message box to paste an image.", Toast.LENGTH_SHORT).show();
                    });
                });
            } catch (Exception error) {
                failed(error);
            } finally {
                closeStreams(streams);
            }
        });
    }

    private void closeStreams(List<InputStream> streams) {
        for (InputStream stream : streams) {
            try { stream.close(); } catch (Exception error) { Log.w("OthrysPaste", "Could not close image", error); }
        }
    }

    private void failed(Exception error) {
        Log.w("OthrysPaste", "Could not paste image", error);
        post(() -> Toast.makeText(getContext(), "Could not paste the image. " + error.getMessage(), Toast.LENGTH_LONG).show());
    }

    @Override public void destroy() {
        reader.shutdownNow();
        super.destroy();
    }
}
