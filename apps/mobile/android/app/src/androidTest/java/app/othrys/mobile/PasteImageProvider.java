package app.othrys.mobile;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.graphics.Bitmap;
import android.graphics.Color;
import java.io.File;
import java.io.FileOutputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.RandomAccessFile;

public class PasteImageProvider extends ContentProvider {
    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) {
        return isOversized(uri) || "image/x-png".equals(uri.getQueryParameter("type")) ? "image/x-png" : "image/png";
    }

    private boolean isOversized(Uri uri) {
        return "oversized.png".equals(uri.getLastPathSegment());
    }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) { return null; }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public synchronized ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (isOversized(uri)) return openImageOfSize("oversized.png", 12 * 1024 * 1024 + 1);
        if ("camera.png".equals(uri.getLastPathSegment())) return openImageOfSize("camera.png", 8 * 1024 * 1024);
        if ("missing.png".equals(uri.getLastPathSegment())) throw new FileNotFoundException("Missing on purpose");
        File file = new File(getContext().getCacheDir(), "paste.png");
        if (file.exists()) return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
        Bitmap bitmap = Bitmap.createBitmap(20, 20, Bitmap.Config.ARGB_8888);
        bitmap.eraseColor(Color.YELLOW);
        try (FileOutputStream output = new FileOutputStream(file)) {
            if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)) {
                throw new IOException("Could not encode the PNG fixture");
            }
        } catch (IOException error) {
            file.delete();
            FileNotFoundException unavailable = new FileNotFoundException("Could not write the PNG fixture");
            unavailable.initCause(error);
            throw unavailable;
        } finally {
            bitmap.recycle();
        }
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    private ParcelFileDescriptor openImageOfSize(String name, long size) throws FileNotFoundException {
        File file = new File(getContext().getCacheDir(), name);
        try (RandomAccessFile output = new RandomAccessFile(file, "rw")) {
            output.setLength(size);
        } catch (IOException error) {
            FileNotFoundException unavailable = new FileNotFoundException("Could not write the large fixture");
            unavailable.initCause(error);
            throw unavailable;
        }
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }
}
