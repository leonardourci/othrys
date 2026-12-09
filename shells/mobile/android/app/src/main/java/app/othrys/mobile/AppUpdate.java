package app.othrys.mobile;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class AppUpdate {
    private static final int NETWORK_TIMEOUT_MS = 15000;
    private static final int MAX_APK_BYTES = 100 * 1024 * 1024;
    private static final int MAX_MANIFEST_BYTES = 16 * 1024;
    private final MainActivity activity;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private int checkGeneration;
    private File pending;
    private boolean awaitingPermission;
    private URL endpoint;
    private JSONObject update;
    private String actionToken;
    private String offeredAction;

    AppUpdate(MainActivity activity) {
        this.activity = activity;
    }

    void check(String server) {
        clearCheck();
        if (server == null) return;
        int generation = checkGeneration;
        executor.execute(() -> {
            try {
                URL endpoint = new URL(new URL(server), "/android-update");
                JSONObject update;
                HttpURLConnection connection = connect(endpoint);
                try (InputStream input = connection.getInputStream()) {
                    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                    byte[] buffer = new byte[1024];
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        if (bytes.size() + count > MAX_MANIFEST_BYTES) throw new Exception("Update manifest is too large");
                        bytes.write(buffer, 0, count);
                    }
                    update = new JSONObject(bytes.toString("UTF-8"));
                } finally {
                    connection.disconnect();
                }
                int code = update.getInt("versionCode");
                if (code <= BuildConfig.VERSION_CODE) return;
                String checksum = update.getString("sha256");
                if (!checksum.matches("[a-f0-9]{64}")
                        || !update.getString("apk").equals(code + "-" + checksum + ".apk")) {
                    throw new Exception("Invalid update manifest");
                }
                activity.runOnUiThread(() -> {
                    if (!isCurrent(generation)) return;
                    this.endpoint = endpoint;
                    this.update = update;
                    show("Update Othrys", "A new Android app is available (" + update.optString("versionName")
                            + "). Your connection and login will be kept. Android will ask you to confirm installation.", "Update", "download");
                });
            } catch (Exception error) {
                Log.d("OthrysUpdate", "Update check unavailable", error);
            }
        });
    }

    private boolean isCurrent(int generation) {
        return generation == checkGeneration && !activity.isFinishing() && !activity.isDestroyed();
    }

    private HttpURLConnection connect(URL url) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setConnectTimeout(NETWORK_TIMEOUT_MS);
        connection.setReadTimeout(NETWORK_TIMEOUT_MS);
        connection.setInstanceFollowRedirects(false);
        try {
            if (connection.getResponseCode() != 200) throw new Exception("Update server did not return a file");
            return connection;
        } catch (Exception error) {
            connection.disconnect();
            throw error;
        }
    }

    private void download(int generation, URL endpoint, JSONObject update) {
        if (!isCurrent(generation)) return;
        show("Updating Othrys", "Downloading Othrys…", null, null);
        executor.execute(() -> {
            File downloaded = null;
            try {
                File folder = new File(activity.getCacheDir(), "updates");
                if (!folder.mkdirs() && !folder.isDirectory()) {
                    throw new Exception("Could not create update folder");
                }
                File file = File.createTempFile("othrys-", ".apk", folder);
                downloaded = file;
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                HttpURLConnection connection = connect(new URL(endpoint.toString() + "/" + update.getString("apk")));
                try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(file)) {
                    byte[] buffer = new byte[8192];
                    int size = 0;
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        size += count;
                        if (size > MAX_APK_BYTES) throw new Exception("Update is too large");
                        digest.update(buffer, 0, count);
                        output.write(buffer, 0, count);
                    }
                } finally {
                    connection.disconnect();
                }
                StringBuilder hash = new StringBuilder();
                for (byte value : digest.digest()) hash.append(String.format("%02x", value));
                if (!hash.toString().equals(update.getString("sha256"))) throw new Exception("Update checksum mismatch");
                PackageInfo archive = activity.getPackageManager().getPackageArchiveInfo(file.getAbsolutePath(), 0);
                if (archive == null || !activity.getPackageName().equals(archive.packageName)
                        || PackageInfoCompat.getLongVersionCode(archive) != update.getInt("versionCode")) {
                    throw new Exception("Update APK does not match Othrys and the advertised version");
                }
                activity.runOnUiThread(() -> {
                    if (!isCurrent(generation)) {
                        deleteDownload(file);
                        return;
                    }
                    pending = file;
                    install();
                });
            } catch (Exception error) {
                deleteDownload(downloaded);
                Log.w("OthrysUpdate", "Update download failed", error);
                activity.runOnUiThread(() -> {
                    if (!isCurrent(generation)) return;
                    show("Update failed", "Could not download the update. Reconnect to try again.", null, null);
                });
            }
        });
    }

    private void install() {
        if (activity.isFinishing() || activity.isDestroyed() || pending == null) return;
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            show("Allow Othrys updates", "Turn on Allow from this source, then return to Othrys to install the update.", "Open settings", "settings");
            return;
        }
        awaitingPermission = false;
        try {
            Uri apk = FileProvider.getUriForFile(activity, activity.getPackageName() + ".updates", pending);
            Intent install = new Intent(Intent.ACTION_VIEW).setDataAndType(apk, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivity(install);
            pending = null;
            activity.showNativeSurface(null);
        } catch (ActivityNotFoundException | IllegalArgumentException | SecurityException error) {
            installationUnavailable(error);
        }
    }

    private void openInstallSettings() {
        try {
            activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName())));
            awaitingPermission = true;
            activity.showNativeSurface(null);
        } catch (ActivityNotFoundException | SecurityException error) {
            installationUnavailable(error);
        }
    }

    private void installationUnavailable(RuntimeException error) {
        discardPending();
        Log.w("OthrysUpdate", "Could not open Android installation", error);
        show("Update failed", "Could not open Android installation.", null, null);
    }

    private void discardPending() {
        awaitingPermission = false;
        deleteDownload(pending);
        pending = null;
    }

    private void deleteDownload(File file) {
        if (file != null && !file.delete()) {
            Log.w("OthrysUpdate", "Could not remove update download");
        }
    }

    private void show(String title, String message, String label, String action) {
        offeredAction = action;
        actionToken = java.util.UUID.randomUUID().toString();
        try {
            JSONObject surface = new JSONObject().put("title", title).put("message", message)
                    .put("token", actionToken);
            if (action != null) surface.put("action", action).put("label", label);
            activity.showNativeSurface(surface);
        } catch (org.json.JSONException error) {
            throw new IllegalStateException(error);
        }
    }

    void act(String token, String action) {
        if (actionToken == null || !actionToken.equals(token)) return;
        if (!"dismiss".equals(action) && !java.util.Objects.equals(offeredAction, action)) return;
        actionToken = null;
        if ("download".equals(action) && endpoint != null && update != null) {
            download(checkGeneration, endpoint, update);
        } else if ("settings".equals(action) && pending != null) {
            openInstallSettings();
        } else {
            discardPending();
            activity.showNativeSurface(null);
        }
    }

    void resume() {
        if (!awaitingPermission || Build.VERSION.SDK_INT < 26) return;
        if (activity.getPackageManager().canRequestPackageInstalls()) {
            install();
        } else {
            discardPending();
        }
    }

    void clearCheck() {
        checkGeneration++;
        actionToken = null;
        endpoint = null;
        update = null;
        activity.showNativeSurface(null);
        discardPending();
    }

    void close() {
        clearCheck();
        executor.shutdownNow();
    }
}
