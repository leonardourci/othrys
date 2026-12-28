package app.othrys.mobile.notifications;

import org.unifiedpush.android.connector.PushService;
import org.unifiedpush.android.connector.FailedReason;
import org.unifiedpush.android.connector.data.PushEndpoint;
import org.unifiedpush.android.connector.data.PushMessage;
import org.json.JSONException;
import org.json.JSONObject;
import java.time.Instant;

public final class NotificationReceiver extends PushService {
    @Override public void onNewEndpoint(PushEndpoint endpoint, String instance) {
        NotificationStore store = new NotificationStore(this);
        if (endpoint.getPubKeySet() == null) { store.failure(instance, "ENCRYPTION_REQUIRED", true); return; }
        try {
            JSONObject keys = new JSONObject().put("p256dh", endpoint.getPubKeySet().getPubKey()).put("auth", endpoint.getPubKeySet().getAuth());
            store.endpoint(instance, new JSONObject().put("endpoint", endpoint.getUrl()).put("keys", keys));
        } catch (JSONException error) { throw new IllegalStateException(error); }
    }

    @Override public void onMessage(PushMessage message, String instance) {
        NotificationStore.Device device = new NotificationStore(this).forInstance(instance);
        if (device != null) NotificationDisplay.show(this, device, message.getContent(), message.getDecrypted(), Instant.now());
    }

    @Override public void onRegistrationFailed(FailedReason reason, String instance) {
        new NotificationStore(this).failure(instance, reason.name(), false);
    }

    @Override public void onUnregistered(String instance) {
        new NotificationStore(this).failure(instance, "UNREGISTERED", true);
    }
}
