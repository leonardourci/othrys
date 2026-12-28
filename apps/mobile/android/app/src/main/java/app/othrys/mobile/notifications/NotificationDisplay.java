package app.othrys.mobile.notifications;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import app.othrys.mobile.MainActivity;
import app.othrys.mobile.R;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.format.FormatStyle;
import java.util.Locale;
import java.util.UUID;
import java.util.Scanner;
import java.util.Set;
import java.util.HashSet;
import java.util.List;
import java.util.regex.Pattern;

public final class NotificationDisplay {
    public static final String TAP_ACTION = "app.othrys.NOTIFICATION";
    private static final String CHANNEL = "othrys-notifications";
    private static final int MAX_PAYLOAD_BYTES = 4096;
    private static final Pattern ID = Pattern.compile("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");
    private static final Pattern PAGE = Pattern.compile("/titan/[A-Za-z0-9][A-Za-z0-9._-]{0,63}/");
    private static JSONObject policy;

    private static synchronized JSONObject policy(Context context) {
        if (policy == null) {
            try (var input = context.getAssets().open("notifications-display.json"); var text = new Scanner(input, StandardCharsets.UTF_8.name())) {
                policy = new JSONObject(text.useDelimiter("\\A").next());
            } catch (IOException | JSONException error) { throw new IllegalStateException("Notification display policy is unavailable", error); }
        }
        return policy;
    }

    public static long markerTtl(Context context) { return policy(context).optLong("markerTtlMs"); }

    public static String timing(Context context, String dueAt, String heldUntil, Instant now, ZoneId zone, Locale locale) {
        JSONObject rule = policy(context);
        if (heldUntil != null && !heldUntil.isEmpty()) return rule.optString("heldLabel");
        if (dueAt == null || dueAt.isEmpty()) return null;
        Instant due;
        try { due = Instant.parse(dueAt); }
        catch (DateTimeParseException invalid) { return null; }
        if (now.toEpochMilli() - due.toEpochMilli() < rule.optLong("lateAfterMs")) return null;
        String time = DateTimeFormatter.ofPattern("HH:mm", locale).withZone(zone).format(due);
        String prefix = rule.optString("latePrefix");
        if (due.atZone(zone).toLocalDate().equals(now.atZone(zone).toLocalDate())) return prefix + time;
        String date = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale).withZone(zone).format(due);
        return prefix + date + " " + time;
    }

    public static String origin(String address) {
        if (address == null) return null;
        Uri uri = Uri.parse(address);
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) return null;
        String authority = uri.getEncodedAuthority();
        int port = uri.getPort();
        if (port != -1) authority = authority.substring(0, authority.lastIndexOf(':'));
        if (port != -1 && port != 443) authority += ":" + port;
        return new Uri.Builder().scheme("https").encodedAuthority(authority.toLowerCase(Locale.ROOT)).build().toString();
    }

    public static boolean sameOrigin(String first, String second) {
        String left = origin(first);
        String right = origin(second);
        if (left == null || right == null) return false;
        Uri a = Uri.parse(left);
        Uri b = Uri.parse(right);
        return a.getHost().equalsIgnoreCase(b.getHost()) && port(a) == port(b);
    }

    private static int port(Uri uri) { return uri.getPort() == -1 ? 443 : uri.getPort(); }

    public static boolean allowedUrl(String origin, String url) {
        if (!sameOrigin(origin, url)) return false;
        String path = Uri.parse(url).getPath();
        return "/".equals(path) || (path != null && PAGE.matcher(path).matches());
    }

    public static boolean allowed(Context context) {
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
            if (channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
        }
        return true;
    }

    public static final class Content {
        public final String id;
        public final String title;
        public final String body;
        public final String url;
        private Content(String id, String title, String body, String url) { this.id = id; this.title = title; this.body = body; this.url = url; }
    }

    public static Content content(Context context, String origin, byte[] bytes, boolean decrypted, Instant now) {
        Content readable = decrypted && bytes.length <= MAX_PAYLOAD_BYTES ? readable(context, origin, bytes, now) : null;
        if (readable != null) return readable;
        String id = UUID.nameUUIDFromBytes(bytes).toString();
        return new Content(id, "Othrys", "Open Othrys to see your notification.", origin + "/");
    }

    private static Content readable(Context context, String origin, byte[] bytes, Instant now) {
        try {
            JSONObject notice = new JSONObject(new String(bytes, StandardCharsets.UTF_8)).getJSONObject("notification");
            JSONObject data = notice.getJSONObject("data");
            String id = data.getString("id");
            String url = notice.getString("navigate");
            String title = notice.getString("title");
            String body = notice.getString("body");
            boolean valid = ID.matcher(id).matches() && id.equals(notice.getString("tag"))
                    && id.equals(Uri.parse(url).getQueryParameter("notification")) && allowedUrl(origin, url)
                    && !title.isEmpty() && title.length() <= 160 && body.length() <= 3000;
            if (!valid) return null;
            String timing = timing(context, data.optString("dueAt", null), data.optString("heldUntil", null), now, ZoneId.systemDefault(), Locale.getDefault());
            if (timing != null) body = timing + "\n" + body;
            return new Content(id, title, body, url);
        } catch (JSONException | IllegalArgumentException unreadable) {
            return null;
        }
    }

    public static void show(Context context, NotificationStore.Device device, byte[] bytes, boolean decrypted, Instant now) {
        if (!device.enabled || !allowed(context)) return;
        NotificationStore store = new NotificationStore(context);
        Content content = content(context, device.origin, bytes, decrypted, now);
        store.display(NotificationStore.instance(device), content.id, now.toEpochMilli(), markerTtl(context), () -> post(context, store, device, content, now));
    }

    private static void post(Context context, NotificationStore store, NotificationStore.Device device, Content content, Instant now) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Othrys", NotificationManager.IMPORTANCE_DEFAULT));
        String token = store.tap(content.url, now.toEpochMilli());
        Intent open = new Intent(context, MainActivity.class).setAction(TAP_ACTION)
                .setData(Uri.parse("othrys://notification/" + token)).putExtra("notification-token", token)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent press = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder notice = builder(context).setSmallIcon(R.drawable.launcher_mark)
                .setContentTitle(content.title).setContentText(content.body)
                .setStyle(new Notification.BigTextStyle().bigText(content.body)).setContentIntent(press)
                .setAutoCancel(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE);
        Notification publicNotice = builder(context).setSmallIcon(R.drawable.launcher_mark).setContentTitle("Othrys").setContentText("New notification").build();
        notice.setPublicVersion(publicNotice);
        manager.notify(device.id + ":" + content.id, 0, notice.build());
    }

    static Notification.Builder builder(Context context) {
        if (Build.VERSION.SDK_INT >= 26) return new Notification.Builder(context, CHANNEL);
        return new Notification.Builder(context).setDefaults(Notification.DEFAULT_SOUND);
    }

    public static void read(Context context, String device, List<String> ids, long now) {
        Set<String> valid = new HashSet<>();
        for (String id : ids) if (ID.matcher(id).matches()) valid.add(id);
        if (valid.isEmpty()) return;
        new NotificationStore(context).rememberRead(device, valid, now, markerTtl(context));
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        String prefix = device + ":";
        for (var notice : manager.getActiveNotifications()) {
            String tag = notice.getTag();
            if (tag != null && tag.startsWith(prefix) && valid.contains(tag.substring(prefix.length()))) manager.cancel(tag, notice.getId());
        }
    }
}
