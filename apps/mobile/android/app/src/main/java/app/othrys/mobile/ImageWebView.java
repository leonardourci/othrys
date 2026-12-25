package app.othrys.mobile;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.graphics.Rect;
import android.view.MotionEvent;
import android.view.View;
import android.util.AttributeSet;
import android.util.Base64;
import android.util.Log;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputConnectionWrapper;
import android.view.inputmethod.InputContentInfo;
import com.getcapacitor.CapacitorWebView;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Objects;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

public final class ImageWebView extends CapacitorWebView {
    private static final String IMAGE_MIME_TYPE = "image/*";
    private static final String LOG_TAG = "OthrysPaste";
    private static final int MAX_IMAGE_BYTES = 5 * 1024 * 1024 * 3 / 4;
    private static final int IMAGE_PASTE_MENU_GROUP = 1;
    private final ExecutorService reader = Executors.newSingleThreadExecutor();
    private BooleanSupplier imagePasteAllowed = () -> false;
    private Consumer<String> showPasteError;
    private volatile int pageGeneration;
    private float touchX;
    private float touchY;

    public ImageWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override public boolean performLongClick() {
        if (super.performLongClick()) return true;
        if (!canOfferImagePaste()) return false;
        if (getHitTestResult().getType() != HitTestResult.EDIT_TEXT_TYPE) return false;
        int generation = pageGeneration;
        return super.startActionMode(new ActionMode.Callback2() {
            @Override public boolean onCreateActionMode(ActionMode mode, Menu menu) {
                return addPaste(menu);
            }
            @Override public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
                return updatePasteMenu(menu, generation);
            }
            @Override public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                if (!pasteImage(mode, item, generation)) mode.finish();
                return true;
            }
            @Override public void onDestroyActionMode(ActionMode mode) {}
            @Override public void onGetContentRect(ActionMode mode, View view, Rect rect) {
                rect.set((int) touchX, (int) touchY, (int) touchX + 1, (int) touchY + 1);
            }
        }, ActionMode.TYPE_FLOATING) != null;
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
            touchX = event.getX();
            touchY = event.getY();
        }
        return super.onTouchEvent(event);
    }

    void allowImagePaste(BooleanSupplier allowed, Consumer<String> showError) {
        showPasteError = showError;
        imagePasteAllowed = allowed;
    }

    void onMainFrameNavigation() {
        pageGeneration++;
    }

    @Override public InputConnection onCreateInputConnection(EditorInfo editor) {
        InputConnection connection = super.onCreateInputConnection(editor);
        if (connection == null || !imagePasteAllowed.getAsBoolean() || Build.VERSION.SDK_INT < 25) return connection;
        editor.contentMimeTypes = new String[]{IMAGE_MIME_TYPE};
        String page = getUrl();
        int generation = pageGeneration;
        return new InputConnectionWrapper(connection, false) {
            @Override public boolean commitContent(InputContentInfo content, int flags, Bundle options) {
                Uri uri = content.getContentUri();
                if (!"content".equals(uri.getScheme()) || !content.getDescription().hasMimeType(IMAGE_MIME_TYPE)) return false;
                return post(() -> {
                    if (!canDeliverTo(page, generation)) return;
                    reader.execute(() -> {
                        if (generation != pageGeneration) return;
                        boolean permissionRequested = false;
                        try {
                            if ((flags & InputConnection.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0) {
                                content.requestPermission();
                                permissionRequested = true;
                            }
                            JSONArray images = new JSONArray();
                            String type = imageType(uri);
                            if (type == null) throw new IOException("Image is unavailable");
                            appendImage(images, uri, type, MAX_IMAGE_BYTES);
                            deliverImages(page, generation, images);
                        } catch (IOException | JSONException | RuntimeException error) {
                            failed(page, generation, error);
                        } finally {
                            if (permissionRequested) {
                                try {
                                    content.releasePermission();
                                } catch (RuntimeException error) {
                                    Log.w(LOG_TAG, "Could not release image permission", error);
                                }
                            }
                        }
                    });
                });
            }
        };
    }

    private String imageType(Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme())) return null;
        String type = getContext().getContentResolver().getType(uri);
        return type != null && type.startsWith("image/") ? type : null;
    }

    private boolean isImageOnly(ClipDescription description) {
        if (description == null || !description.hasMimeType(IMAGE_MIME_TYPE)) return false;
        return !description.hasMimeType("text/*");
    }

    private boolean canOfferImagePaste() {
        if (!imagePasteAllowed.getAsBoolean()) return false;
        ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
        return isImageOnly(clipboard.getPrimaryClipDescription());
    }

    private ClipData imageOnlyClip() {
        ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
        ClipData clip = clipboard.getPrimaryClip();
        if (clip == null || !isImageOnly(clip.getDescription())) return null;
        boolean containsImageUri = false;
        for (int index = 0; index < clip.getItemCount(); index++) {
            ClipData.Item item = clip.getItemAt(index);
            if (item.getText() != null || item.getHtmlText() != null) return null;
            Uri uri = item.getUri();
            if (uri != null && "content".equals(uri.getScheme())) containsImageUri = true;
        }
        return containsImageUri ? clip : null;
    }

    @Override public ActionMode startActionMode(ActionMode.Callback callback, int type) {
        if (!imagePasteAllowed.getAsBoolean()) return super.startActionMode(callback, type);
        int generation = pageGeneration;
        return super.startActionMode(new ActionMode.Callback2() {
            @Override public boolean onCreateActionMode(ActionMode mode, Menu menu) {
                boolean created = callback.onCreateActionMode(mode, menu);
                if (created) updatePasteMenu(menu, generation);
                return created;
            }
            @Override public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
                boolean changed = callback.onPrepareActionMode(mode, menu);
                return updatePasteMenu(menu, generation) || changed;
            }
            @Override public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                if (pasteImage(mode, item, generation)) return true;
                if (item.getGroupId() != IMAGE_PASTE_MENU_GROUP) return callback.onActionItemClicked(mode, item);
                mode.invalidate();
                return true;
            }
            @Override public void onDestroyActionMode(ActionMode mode) { callback.onDestroyActionMode(mode); }
            @Override public void onGetContentRect(ActionMode mode, View view, Rect rect) {
                if (callback instanceof ActionMode.Callback2) ((ActionMode.Callback2) callback).onGetContentRect(mode, view, rect);
                else super.onGetContentRect(mode, view, rect);
            }
        }, type);
    }

    private boolean pasteImage(ActionMode mode, MenuItem item, int generation) {
        if (item.getItemId() != android.R.id.paste) return false;
        if (generation != pageGeneration) return false;
        if (!imagePasteAllowed.getAsBoolean() || reader.isShutdown()) return false;
        ClipData clip = imageOnlyClip();
        if (clip == null) return false;
        paste(clip, generation);
        mode.finish();
        return true;
    }

    private boolean addPaste(Menu menu) {
        if (menu.findItem(android.R.id.paste) != null) return false;
        menu.add(IMAGE_PASTE_MENU_GROUP, android.R.id.paste, Menu.NONE, android.R.string.paste)
                .setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM);
        return true;
    }

    private boolean updatePasteMenu(Menu menu, int generation) {
        if (generation == pageGeneration && canOfferImagePaste()) return addPaste(menu);
        MenuItem paste = menu.findItem(android.R.id.paste);
        if (paste == null || paste.getGroupId() != IMAGE_PASTE_MENU_GROUP) return false;
        menu.removeItem(android.R.id.paste);
        return true;
    }

    private void paste(ClipData clip, int generation) {
        String page = getUrl();
        if (!canDeliverTo(page, generation)) return;
        reader.execute(() -> {
            if (generation != pageGeneration) return;
            try {
                JSONArray images = new JSONArray();
                int remainingBytes = MAX_IMAGE_BYTES;
                for (int index = 0; index < clip.getItemCount(); index++) {
                    Uri uri = clip.getItemAt(index).getUri();
                    String type = imageType(uri);
                    if (type == null) continue;
                    remainingBytes -= appendImage(images, uri, type, remainingBytes);
                }
                if (images.length() == 0) throw new IOException("Image is unavailable");
                deliverImages(page, generation, images);
            } catch (IOException | JSONException | RuntimeException error) {
                failed(page, generation, error);
            }
        });
    }

    private int appendImage(JSONArray images, Uri uri, String type, int remainingBytes) throws IOException, JSONException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (InputStream input = getContext().getContentResolver().openInputStream(uri)) {
            if (input == null) throw new IOException("Image is unavailable");
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (bytes.size() + count > remainingBytes) throw new IOException("Pasted images exceed 3.75 MiB");
                bytes.write(buffer, 0, count);
            }
        }
        if (bytes.size() == 0) throw new IOException("Image is empty");
        images.put(new JSONObject().put("type", type).put("bytes", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)));
        return bytes.size();
    }

    private void deliverImages(String page, int generation, JSONArray images) {
        post(() -> {
            if (!canDeliverTo(page, generation)) return;
            String script = "(()=>{if(location.href!==" + JSONObject.quote(page) + ")return;"
                    + "const target=document.activeElement;if(!target||!target.isContentEditable)return false;"
                    + "const clipboard=new DataTransfer();for(const image of " + images + "){"
                    + "const decoded=atob(image.bytes);const bytes=new Uint8Array(decoded.length);"
                    + "for(let i=0;i<decoded.length;i++)bytes[i]=decoded.charCodeAt(i);"
                    + "clipboard.items.add(new File([bytes],'Pasted image',{type:image.type}));}"
                    + "return !target.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clipboard,bubbles:true,cancelable:true}));})()";
            evaluateJavascript(script, accepted -> {
                if ("false".equals(accepted) && canDeliverTo(page, generation)) {
                    showPasteError.accept("Tap a message box to paste an image.");
                }
            });
        });
    }

    private boolean canDeliverTo(String page, int generation) {
        return !reader.isShutdown() && generation == pageGeneration
                && imagePasteAllowed.getAsBoolean() && Objects.equals(page, getUrl());
    }

    private void failed(String page, int generation, Exception error) {
        Log.w(LOG_TAG, "Could not paste image", error);
        post(() -> {
            if (canDeliverTo(page, generation)) {
                showPasteError.accept("Could not paste the image. " + error.getMessage());
            }
        });
    }

    @Override public void destroy() {
        stopImageReads();
        super.destroy();
    }

    void stopImageReads() {
        reader.shutdownNow();
    }
}
