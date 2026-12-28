package app.othrys.mobile.notifications;

import android.Manifest;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import app.othrys.mobile.MainActivity;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.unifiedpush.android.connector.UnifiedPush;
import java.util.Set;
import java.util.ArrayList;
import java.util.regex.Pattern;

public final class NotificationBridge {
    private static final String NAME = "othrysNotifications";
    private static final int MAX_REQUEST_CHARS = 65536;
    private static final Pattern REQUEST_ID = Pattern.compile("[0-9a-f-]{36}");
    private static final Pattern VAPID = Pattern.compile("[A-Za-z0-9_-]{87}");
    private final MainActivity activity;
    private final WebView view;
    private final NotificationStore store;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ActivityResultLauncher<String> permission;
    private final SharedPreferences.OnSharedPreferenceChangeListener changes;
    private String origin;
    private boolean attached;
    private boolean ready;
    private boolean changePosted;
    private JavaScriptReplyProxy page;
    private Runnable permissionResult;
    private long pageGeneration;

    public NotificationBridge(MainActivity activity, WebView view) {
        this.activity = activity;
        this.view = view;
        store = new NotificationStore(activity);
        permission = activity.registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            String requested = store.takePermission();
            NotificationStore.Device current = requested == null ? null : store.get(requested);
            if (current != null) {
                if (granted && NotificationDisplay.allowed(activity)) store.change(requested, saved -> saved.enabled = true);
                else deny(current);
            }
            Runnable reply = permissionResult;
            permissionResult = null;
            if (reply != null) reply.run();
            changed();
        });
        changes = (preferences, key) -> changed();
        store.preferences().registerOnSharedPreferenceChangeListener(changes);
    }

    public void connect(String server) {
        pageStarted();
        if (attached) WebViewCompat.removeWebMessageListener(view, NAME);
        attached = false;
        origin = NotificationDisplay.origin(server);
        if (origin == null || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(view, NAME, Set.of(origin), (source, message, sourceOrigin, isMainFrame, reply) -> {
            if (!isMainFrame || !NotificationDisplay.sameOrigin(origin, sourceOrigin.toString())) return;
            String text = message.getData();
            if (text == null || text.length() > MAX_REQUEST_CHARS) return;
            ready = true;
            JSONObject parsed = readRequest(text);
            if (parsed != null) request(parsed, reply);
        });
        attached = true;
    }

    private static JSONObject readRequest(String text) {
        try { return new JSONObject(text); }
        catch (JSONException notJson) { return null; }
    }

    public void pageStarted() { ready = false; page = null; pageGeneration += 1; }

    public void pageFinished(String url) {
        ready = NotificationDisplay.sameOrigin(origin, url);
        if (ready) changed();
    }

    public void resume() {
        if (!NotificationDisplay.allowed(activity)) return;
        for (NotificationStore.Device device : store.devices()) {
            if (device.enabled && device.origin.equals(origin) && VAPID.matcher(device.key).matches() && available()) {
                register(device);
            }
        }
        changed();
    }

    public String acceptTap(Intent intent) {
        if (!NotificationDisplay.TAP_ACTION.equals(intent.getAction())) return null;
        String url = store.acceptTap(intent.getStringExtra("notification-token"));
        if (url == null || !NotificationDisplay.allowedUrl(NotificationDisplay.origin(url), url)) return null;
        changed();
        return url;
    }

    public String pendingUrl(String server) {
        String url = store.pendingUrl();
        return NotificationDisplay.sameOrigin(server, url) ? url : null;
    }

    private boolean available() { return UnifiedPush.getDistributors(activity).contains(activity.getPackageName()); }

    private JSONObject snapshot(NotificationStore.Device device) throws JSONException {
        return new JSONObject().put("id", device.id).put("enabled", device.enabled)
                .put("permission", NotificationDisplay.allowed(activity)).put("available", available())
                .put("permissionAsked", store.preferences().getBoolean("permission-asked", false))
                .put("subscription", device.subscription).put("key", device.key).put("failure", device.failure).put("pending", store.pending(origin));
    }

    private void request(JSONObject request, JavaScriptReplyProxy reply) {
        String id = request.optString("id", "");
        if (!REQUEST_ID.matcher(id).matches()) return;
        String installation;
        String action;
        String key = null;
        String token = null;
        String notice = null;
        JSONArray ids = null;
        try {
            installation = request.getString("installation");
            action = request.getString("action");
            if ("register".equals(action)) key = request.getString("key");
            else if ("read".equals(action)) ids = request.getJSONArray("ids");
            else if ("opened".equals(action)) token = request.getString("token");
            else if ("shown".equals(action)) notice = request.getString("notice");
        } catch (JSONException incomplete) {
            fail(reply, id, "This app received an incomplete notification request.");
            return;
        }
        if (installation.isEmpty() || installation.length() > 256) {
            fail(reply, id, "This app received an invalid notification request.");
            return;
        }
        if (!Set.of("status", "enable", "disable", "register", "read", "opened", "shown").contains(action)) {
            fail(reply, id, "This app received an unknown notification request.");
            return;
        }
        page = reply;
        NotificationStore.Device device = store.device(origin, installation);
        if ("shown".equals(action)) {
            if (!REQUEST_ID.matcher(notice).matches()) { respond(reply, id, device, "This app received an invalid notification ID."); return; }
            respond(reply, id, device, null, !store.shown(device.id, notice, System.currentTimeMillis(), NotificationDisplay.markerTtl(activity)));
            return;
        }
        if ("enable".equals(action)) {
            if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                if (permissionResult != null) { respond(reply, id, device, "Notification permission is already being requested."); return; }
                String deviceId = device.id;
                long generation = pageGeneration;
                permissionResult = () -> {
                    if (generation == pageGeneration) respond(reply, id, store.get(deviceId), null);
                };
                store.awaitPermission(deviceId);
                permission.launch(Manifest.permission.POST_NOTIFICATIONS);
                return;
            }
            device = NotificationDisplay.allowed(activity) ? store.change(device.id, current -> current.enabled = true) : deny(device);
        } else if ("disable".equals(action)) {
            store.takePermission();
            String previous = NotificationStore.instance(device);
            device = store.change(device.id, current -> { current.enabled = false; current.subscription = null; current.failure = ""; });
            UnifiedPush.unregister(activity, previous);
        } else if ("register".equals(action)) {
            if (!VAPID.matcher(key).matches()) { respond(reply, id, device, "Othrys did not provide a valid notification key."); return; }
            if (!device.enabled || !NotificationDisplay.allowed(activity)) { respond(reply, id, device, null); return; }
            if (!available()) { respond(reply, id, device, "Notifications in this app need Google Play Services."); return; }
            boolean changedKey = !device.key.equals(key);
            String newKey = key;
            if (changedKey) UnifiedPush.unregister(activity, NotificationStore.instance(device));
            device = store.change(device.id, current -> {
                current.key = newKey;
                current.failure = "";
                if (changedKey) current.subscription = null;
            });
            register(device);
        } else if ("read".equals(action)) {
            ArrayList<String> read = new ArrayList<>();
            for (int index = 0; index < ids.length(); index++) read.add(ids.optString(index));
            NotificationDisplay.read(activity, device.id, read, System.currentTimeMillis());
        } else if ("opened".equals(action)) {
            store.opened(token);
        }
        respond(reply, id, device, null);
    }

    private NotificationStore.Device deny(NotificationStore.Device device) {
        String previous = NotificationStore.instance(device);
        NotificationStore.Device saved = store.deny(device.id);
        UnifiedPush.unregister(activity, previous);
        return saved;
    }

    private void fail(JavaScriptReplyProxy reply, String id, String error) {
        if (!ready) return;
        try { reply.postMessage(new JSONObject().put("id", id).put("error", error).toString()); }
        catch (JSONException invalid) { throw new IllegalStateException(invalid); }
    }

    private void register(NotificationStore.Device device) {
        UnifiedPush.saveDistributor(activity, activity.getPackageName());
        UnifiedPush.register(activity, NotificationStore.instance(device), "Othrys", device.key);
    }

    private void respond(JavaScriptReplyProxy reply, String id, NotificationStore.Device device, String error) {
        respond(reply, id, device, error, null);
    }

    private void respond(JavaScriptReplyProxy reply, String id, NotificationStore.Device device, String error, Boolean shown) {
        if (!ready) return;
        try {
            JSONObject result = snapshot(device);
            if (shown != null) result.put("shown", shown);
            reply.postMessage(new JSONObject().put("id", id).put("result", result).put("error", error).toString());
        } catch (JSONException invalid) { throw new IllegalStateException(invalid); }
    }

    private void changed() {
        if (changePosted) return;
        changePosted = true;
        main.post(() -> {
            changePosted = false;
            if (page != null && ready) page.postMessage("{\"type\":\"changed\"}");
        });
    }

    public void close() {
        main.removeCallbacksAndMessages(null);
        changePosted = false;
        store.preferences().unregisterOnSharedPreferenceChangeListener(changes);
        permission.unregister();
        pageStarted();
    }
}
