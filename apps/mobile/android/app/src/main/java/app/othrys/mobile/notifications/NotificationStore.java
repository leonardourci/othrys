package app.othrys.mobile.notifications;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;
import java.nio.charset.StandardCharsets;
import java.util.Set;

public final class NotificationStore {
    private static final String RECORD_PREFIX = "device.";
    private static final Object LOCK = new Object();
    private final SharedPreferences preferences;

    public NotificationStore(Context context) {
        preferences = context.getSharedPreferences("notifications", Context.MODE_PRIVATE);
    }

    public SharedPreferences preferences() { return preferences; }

    public static String instance(Device device) {
        return UUID.nameUUIDFromBytes((device.id + ":" + device.key).getBytes(StandardCharsets.UTF_8)).toString();
    }

    public Device forInstance(String instance) {
        synchronized (LOCK) {
            for (Device candidate : devices()) if (instance(candidate).equals(instance)) return candidate;
            return null;
        }
    }

    public static final class Device {
        public final String id;
        public final String origin;
        public final String installation;
        public boolean enabled;
        public String key;
        public JSONObject subscription;
        public String failure;

        private Device(JSONObject value) throws JSONException {
            id = value.getString("id");
            origin = value.getString("origin");
            installation = value.getString("installation");
            enabled = value.optBoolean("enabled");
            key = value.optString("key", "");
            subscription = value.optJSONObject("subscription");
            failure = value.optString("failure", "");
        }

        private JSONObject json() throws JSONException {
            return new JSONObject().put("id", id).put("origin", origin).put("installation", installation)
                    .put("enabled", enabled).put("key", key).put("subscription", subscription).put("failure", failure);
        }
    }

    public Device device(String origin, String installation) {
        synchronized (LOCK) {
            for (Device candidate : devices()) {
                if (candidate.origin.equals(origin) && candidate.installation.equals(installation)) return candidate;
            }
            try {
                Device created = new Device(new JSONObject().put("id", UUID.randomUUID().toString())
                        .put("origin", origin).put("installation", installation));
                save(created);
                return created;
            } catch (JSONException error) { throw new IllegalStateException(error); }
        }
    }

    public Device get(String id) {
        synchronized (LOCK) {
            String text = preferences.getString(RECORD_PREFIX + id, null);
            if (text == null) return null;
            try { return new Device(new JSONObject(text)); }
            catch (JSONException error) { throw new IllegalStateException("Saved notification device is invalid", error); }
        }
    }

    public List<Device> devices() {
        synchronized (LOCK) {
            List<Device> devices = new ArrayList<>();
            for (String key : preferences.getAll().keySet()) {
                if (key.startsWith(RECORD_PREFIX)) {
                    Device device = get(key.substring(RECORD_PREFIX.length()));
                    if (device != null) devices.add(device);
                }
            }
            return devices;
        }
    }

    private void save(Device device) {
        synchronized (LOCK) {
            try { commit(preferences.edit().putString(RECORD_PREFIX + device.id, device.json().toString())); }
            catch (JSONException error) { throw new IllegalStateException(error); }
        }
    }

    public Device change(String id, Consumer<Device> update) {
        synchronized (LOCK) {
            Device current = get(id);
            if (current == null) throw new IllegalStateException("Notification device is unavailable");
            update.accept(current);
            save(current);
            return current;
        }
    }

    public Device deny(String id) {
        synchronized (LOCK) {
            Device saved = change(id, current -> { current.enabled = false; current.subscription = null; current.failure = ""; });
            commit(preferences.edit().putBoolean("permission-asked", true));
            return saved;
        }
    }

    public void awaitPermission(String id) {
        synchronized (LOCK) { commit(preferences.edit().putString("permission-device", id).putBoolean("permission-asked", true)); }
    }

    public String takePermission() {
        synchronized (LOCK) {
            String id = preferences.getString("permission-device", null);
            if (id != null) commit(preferences.edit().remove("permission-device"));
            return id;
        }
    }

    public void endpoint(String instance, JSONObject subscription) {
        synchronized (LOCK) {
            Device device = forInstance(instance);
            if (device == null || !device.enabled) return;
            if (device.subscription != null && device.subscription.toString().equals(subscription.toString()) && device.failure.isEmpty()) return;
            device.subscription = subscription;
            device.failure = "";
            save(device);
        }
    }

    public void failure(String instance, String reason, boolean unregistered) {
        synchronized (LOCK) {
            Device device = forInstance(instance);
            if (device == null || !device.enabled) return;
            device.failure = reason;
            if (unregistered) device.subscription = null;
            save(device);
        }
    }

    public boolean claim(String device, String id, long now, long ttl) {
        synchronized (LOCK) {
            String marker = "seen." + device + "." + id;
            SharedPreferences.Editor edit = preferences.edit();
            boolean seen = preferences.getLong(marker, 0) > now - ttl;
            prune(edit, now, ttl);
            if (!seen) edit.putLong(marker, now);
            commit(edit);
            return !seen;
        }
    }

    public void rememberRead(String device, Set<String> ids, long now, long ttl) {
        synchronized (LOCK) {
            SharedPreferences.Editor edit = preferences.edit();
            prune(edit, now, ttl);
            for (String id : ids) edit.putLong("seen." + device + "." + id, now);
            commit(edit);
        }
    }

    private void prune(SharedPreferences.Editor edit, long now, long ttl) {
        for (String key : preferences.getAll().keySet()) {
            if ((key.startsWith("seen.") || key.startsWith("shown.") || key.startsWith("tap-time.")) && preferences.getLong(key, 0) <= now - ttl) {
                edit.remove(key);
                if (key.startsWith("tap-time.")) edit.remove("tap." + key.substring("tap-time.".length()));
            }
        }
    }

    public String tap(String url, long now) {
        synchronized (LOCK) {
            String token = UUID.randomUUID().toString();
            commit(preferences.edit().putString("tap." + token, url).putLong("tap-time." + token, now));
            return token;
        }
    }

    public boolean display(String instance, String id, long now, long ttl, Runnable show) {
        synchronized (LOCK) {
            Device device = forInstance(instance);
            if (device == null || !device.enabled) return false;
            if (preferences.getLong("seen." + device.id + "." + id, 0) > now - ttl) return false;
            commit(preferences.edit().putLong("shown." + device.id + "." + id, now));
            show.run();
            claim(device.id, id, now, ttl);
            return true;
        }
    }

    public boolean shown(String device, String id, long now, long ttl) {
        synchronized (LOCK) {
            for (String marker : preferences.getAll().keySet()) {
                if (marker.startsWith("shown.") && marker.endsWith("." + id)) return true;
            }
            return false;
        }
    }

    public String acceptTap(String token) {
        synchronized (LOCK) {
            if (token == null) return null;
            String url = preferences.getString("tap." + token, null);
            if (url == null) return null;
            commit(preferences.edit().putString("pending-token", token).putString("pending-url", url)
                    .remove("tap." + token).remove("tap-time." + token));
            return url;
        }
    }

    public String pendingUrl() { return preferences.getString("pending-url", null); }

    public JSONObject pending(String origin) throws JSONException {
        String url = pendingUrl();
        if (url == null || !NotificationDisplay.sameOrigin(origin, url)) return null;
        return new JSONObject().put("url", url).put("token", preferences.getString("pending-token", ""));
    }

    public void opened(String token) {
        synchronized (LOCK) {
            if (token.equals(preferences.getString("pending-token", null))) {
                commit(preferences.edit().remove("pending-token").remove("pending-url"));
            }
        }
    }

    private void commit(SharedPreferences.Editor edit) {
        if (!edit.commit()) throw new IllegalStateException("Notification preferences could not be saved");
    }
}
