package app.othrys.mobile;

import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import android.widget.Toast;
import androidx.core.content.FileProvider;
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
    private final MainActivity activity;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private String checkedServer;
    private File pending;
    private boolean awaitingPermission;

    AppUpdate(MainActivity activity) {
        this.activity = activity;
    }

    void check(String server) {
        if (server == null || server.equals(checkedServer)) return;
        checkedServer = server;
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
                        if (bytes.size() + count > 16384) throw new Exception("Update manifest is too large");
                        bytes.write(buffer, 0, count);
                    }
                    update = new JSONObject(bytes.toString("UTF-8"));
                } finally {
                    connection.disconnect();
                }
                int code = update.getInt("versionCode");
                if (code <= BuildConfig.VERSION_CODE) return;
                if (!update.getString("apk").equals(code + ".apk")
                        || !update.getString("sha256").matches("[a-f0-9]{64}")) {
                    throw new Exception("Invalid update manifest");
                }
                activity.runOnUiThread(() -> {
                    if (activity.isFinishing() || activity.isDestroyed()) return;
                    new AlertDialog.Builder(activity)
                            .setTitle("Update Othrys")
                            .setMessage("A new Android app is available (" + update.optString("versionName")
                                    + "). Your connection and login will be kept. Android will ask you to confirm installation.")
                            .setNegativeButton("Later", null)
                            .setPositiveButton("Update", (dialog, which) -> download(endpoint, update))
                            .show();
                });
            } catch (Exception error) {
                Log.d("OthrysUpdate", "Update check unavailable", error);
            }
        });
    }

    private HttpURLConnection connect(URL url) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setConnectTimeout(NETWORK_TIMEOUT_MS);
        connection.setReadTimeout(NETWORK_TIMEOUT_MS);
        connection.setInstanceFollowRedirects(false);
        if (connection.getResponseCode() != 200) {
            connection.disconnect();
            throw new Exception("Update server did not return a file");
        }
        return connection;
    }

    private void download(URL endpoint, JSONObject update) {
        Toast.makeText(activity, "Downloading Othrys…", Toast.LENGTH_SHORT).show();
        executor.execute(() -> {
            File file = new File(activity.getCacheDir(), "updates/Othrys.apk");
            try {
                if (!file.getParentFile().isDirectory() && !file.getParentFile().mkdirs()) {
                    throw new Exception("Could not create update folder");
                }
                HttpURLConnection connection = connect(new URL(endpoint.toString() + "/" + update.getString("apk")));
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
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
                activity.runOnUiThread(() -> {
                    pending = file;
                    install();
                });
            } catch (Exception error) {
                file.delete();
                Log.w("OthrysUpdate", "Update download failed", error);
                activity.runOnUiThread(() -> Toast.makeText(activity, "Could not download the update. Reopen Othrys to try again.", Toast.LENGTH_LONG).show());
            }
        });
    }

    private void install() {
        if (activity.isFinishing() || activity.isDestroyed() || pending == null) return;
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            awaitingPermission = true;
            new AlertDialog.Builder(activity)
                    .setTitle("Allow Othrys updates")
                    .setMessage("Turn on Allow from this source, then return to Othrys to install the update.")
                    .setNegativeButton("Cancel", (dialog, which) -> awaitingPermission = false)
                    .setPositiveButton("Open settings", (dialog, which) -> activity.startActivity(new Intent(
                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.getPackageName()))))
                    .show();
            return;
        }
        awaitingPermission = false;
        Uri apk = FileProvider.getUriForFile(activity, activity.getPackageName() + ".updates", pending);
        Intent install = new Intent(Intent.ACTION_VIEW).setDataAndType(apk, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        activity.startActivity(install);
        pending = null;
    }

    void resume() {
        if (awaitingPermission && Build.VERSION.SDK_INT >= 26 && activity.getPackageManager().canRequestPackageInstalls()) install();
    }

    void close() {
        executor.shutdownNow();
    }
}
