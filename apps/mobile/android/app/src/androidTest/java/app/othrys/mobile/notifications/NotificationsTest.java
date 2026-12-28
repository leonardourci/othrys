package app.othrys.mobile.notifications;

import android.content.Context;
import android.app.NotificationManager;
import android.app.Notification;
import android.os.Build;
import android.os.SystemClock;
import android.os.ParcelFileDescriptor;
import androidx.test.platform.app.InstrumentationRegistry;
import app.othrys.mobile.BuildConfig;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneId;
import java.util.Locale;
import java.util.UUID;
import java.util.Scanner;
import java.util.List;
import java.util.concurrent.TimeUnit;
import static org.junit.Assert.*;

public class NotificationsTest {
    private Context context;
    private NotificationStore store;
    private static final String ORIGIN = "https://example.test";

    @Before public void setup() {
        context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        context.getSharedPreferences("notifications", Context.MODE_PRIVATE).edit().clear().commit();
        store = new NotificationStore(context);
        context.getSystemService(NotificationManager.class).cancelAll();
    }

    @Test public void timingUsesArrivalClockAndTheSharedThreshold() {
        String due = "2026-12-28T09:00:00.000Z";
        ZoneId utc = ZoneId.of("UTC");
        assertNull(NotificationDisplay.timing(context, due, null, Instant.parse("2026-12-28T09:01:00Z"), utc, Locale.US));
        assertEquals("Late, due 09:00", NotificationDisplay.timing(context, due, null, Instant.parse("2026-12-28T09:05:00Z"), utc, Locale.US));
        String tomorrow = NotificationDisplay.timing(context, due, null, Instant.parse("2026-12-29T09:05:00Z"), utc, Locale.US);
        assertTrue(tomorrow.contains("Dec 28, 2026"));
        assertTrue(tomorrow.endsWith("09:00"));
        assertNull(NotificationDisplay.timing(context, due, null, Instant.parse("2026-12-28T08:59:00Z"), utc, Locale.US));
        assertEquals("Waited for the morning", NotificationDisplay.timing(context, null, "2026-12-28T08:00:00Z", Instant.parse("2026-12-28T09:00:00Z"), utc, Locale.US));
        assertNull(NotificationDisplay.timing(context, "not a date", null, Instant.parse("2026-12-28T09:00:00Z"), utc, Locale.US));
    }

    @Test public void unreadableOrCrossOriginContentHasAnOthrysFallback() throws Exception {
        String id = UUID.randomUUID().toString();
        JSONObject notice = new JSONObject().put("title", "Made-up reminder").put("body", "Made-up text")
                .put("tag", id).put("navigate", ORIGIN + "/titan/default/?notification=" + id)
                .put("data", new JSONObject().put("id", id));
        byte[] payload = new JSONObject().put("notification", notice).toString().getBytes(StandardCharsets.UTF_8);
        var valid = NotificationDisplay.content(context, ORIGIN, payload, true, Instant.now());
        assertEquals(id, valid.id);
        assertEquals("Made-up text", valid.body);
        assertTrue(valid.url.startsWith(ORIGIN + "/titan/default/"));
        assertEquals(ORIGIN + "/", NotificationDisplay.content(context, ORIGIN, payload, false, Instant.now()).url);
        notice.put("navigate", "https://other.test/titan/default/?notification=" + id);
        payload = new JSONObject().put("notification", notice).toString().getBytes(StandardCharsets.UTF_8);
        assertEquals(ORIGIN + "/", NotificationDisplay.content(context, ORIGIN, payload, true, Instant.now()).url);
        assertEquals("Open Othrys to see your notification.", NotificationDisplay.content(context, ORIGIN, new byte[]{0, 1}, true, Instant.now()).body);
        assertFalse(NotificationDisplay.allowedUrl(ORIGIN, "https://example.test.evil.invalid/titan/default/"));
        assertFalse(NotificationDisplay.allowedUrl(ORIGIN, "http://example.test/titan/default/"));
        assertFalse(NotificationDisplay.allowedUrl(ORIGIN, "https://example.test:444/titan/default/"));
        assertFalse(NotificationDisplay.allowedUrl(ORIGIN, ORIGIN + "/android-update"));
        assertTrue(NotificationDisplay.allowedUrl(ORIGIN, "https://example.test:443/titan/default/"));
    }

    @Test public void deviceIdentityOffAndReadMarkersSurviveProcessRecreation() throws Exception {
        var device = store.device(ORIGIN, "made-up-installation");
        String id = device.id;
        assertFalse(device.enabled);
        assertEquals(id, new NotificationStore(context).device(ORIGIN, "made-up-installation").id);
        assertEquals(id, store.device(NotificationDisplay.origin("https://EXAMPLE.test:443/titan/default/"), "made-up-installation").id);
        assertNotEquals(id, store.device(NotificationDisplay.origin("https://example.test:444/"), "made-up-installation").id);
        assertNotEquals(id, store.device("https://other.test", "made-up-installation").id);
        assertNotEquals(id, store.device(ORIGIN, "replacement-installation").id);
        store.change(id, current -> current.enabled = true);
        JSONObject subscription = new JSONObject().put("endpoint", "https://fcm.googleapis.com/fake")
                .put("keys", new JSONObject().put("p256dh", "made-up-public-key").put("auth", "made-up-auth"));
        store.endpoint(NotificationStore.instance(device), subscription);
        assertNotNull(new NotificationStore(context).get(id).subscription);
        String notice = UUID.randomUUID().toString();
        long now = Instant.parse("2026-12-28T09:00:00Z").toEpochMilli();
        long ttl = NotificationDisplay.markerTtl(context);
        assertTrue(store.claim(id, notice, now, ttl));
        assertFalse(new NotificationStore(context).claim(id, notice, now + 1000, ttl));
        assertTrue(store.claim(id, notice, now + ttl + 1, ttl));
        store.change(id, current -> { current.enabled = false; current.subscription = null; });
        store.endpoint(NotificationStore.instance(device), subscription);
        assertFalse(new NotificationStore(context).get(id).enabled);
        assertNull(store.get(id).subscription);
    }

    @Test public void onlyATokenCreatedByThisAppCanOpenANotice() throws Exception {
        String url = ORIGIN + "/titan/default/?notification=" + UUID.randomUUID();
        assertNull(store.acceptTap(UUID.randomUUID().toString()));
        String token = store.tap(url, System.currentTimeMillis());
        assertEquals(url, store.acceptTap(token));
        assertNull(store.acceptTap(token));
        assertEquals(url, new NotificationStore(context).pending(ORIGIN).getString("url"));
        assertNull(store.pending("https://other.test"));
        store.opened(UUID.randomUUID().toString());
        assertEquals(url, store.pendingUrl());
        store.opened(token);
        assertNull(store.pendingUrl());
    }

    @Test public void aDismissedOrAlreadyReadNoticeDoesNotAlertAgain() throws Exception {
        if (Build.VERSION.SDK_INT >= 33) {
            var command = InstrumentationRegistry.getInstrumentation().getUiAutomation()
                    .executeShellCommand("pm grant " + context.getPackageName() + " android.permission.POST_NOTIFICATIONS");
            try (var input = new ParcelFileDescriptor.AutoCloseInputStream(command); var output = new Scanner(input)) {
                while (output.hasNextLine()) output.nextLine();
            }
        }
        var device = store.device(ORIGIN, "made-up-installation");
        store.change(device.id, current -> current.enabled = true);
        String id = UUID.randomUUID().toString();
        JSONObject notice = new JSONObject().put("title", "Made-up reminder").put("body", "Made-up text").put("tag", id)
                .put("navigate", ORIGIN + "/titan/default/?notification=" + id).put("data", new JSONObject().put("id", id));
        byte[] payload = new JSONObject().put("notification", notice).toString().getBytes(StandardCharsets.UTF_8);
        Instant now = Instant.parse("2026-12-28T09:00:00Z");
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationDisplay.show(context, store.get(device.id), payload, true, now);
        assertEquals(1, settledNoticeCount(manager));
        manager.cancelAll();
        NotificationDisplay.show(context, new NotificationStore(context).get(device.id), payload, true, now);
        assertEquals(0, settledNoticeCount(manager));
        String lateId = UUID.randomUUID().toString();
        NotificationDisplay.read(context, device.id, List.of(lateId), now.toEpochMilli());
        notice.put("tag", lateId).put("navigate", ORIGIN + "/titan/default/?notification=" + lateId)
                .put("data", new JSONObject().put("id", lateId));
        payload = new JSONObject().put("notification", notice).toString().getBytes(StandardCharsets.UTF_8);
        NotificationDisplay.show(context, store.get(device.id), payload, true, now);
        assertEquals(0, settledNoticeCount(manager));
        NotificationStore.Device stale = store.get(device.id);
        store.change(device.id, current -> current.enabled = false);
        String afterOff = UUID.randomUUID().toString();
        notice.put("tag", afterOff).put("navigate", ORIGIN + "/titan/default/?notification=" + afterOff)
                .put("data", new JSONObject().put("id", afterOff));
        payload = new JSONObject().put("notification", notice).toString().getBytes(StandardCharsets.UTF_8);
        NotificationDisplay.show(context, stale, payload, true, now);
        assertEquals(0, settledNoticeCount(manager));
    }

    @Test public void aReplacedSigningKeyRejectsTheOldRegistrationCallback() throws Exception {
        var device = store.device(ORIGIN, "made-up-installation");
        String oldInstance = NotificationStore.instance(device);
        store.change(device.id, current -> { current.enabled = true; current.key = "replacement-public-key"; });
        store.endpoint(oldInstance, new JSONObject().put("endpoint", "https://fcm.googleapis.com/old"));
        assertNull(store.get(device.id).subscription);
        String currentInstance = NotificationStore.instance(store.get(device.id));
        store.endpoint(currentInstance, new JSONObject().put("endpoint", "https://fcm.googleapis.com/current"));
        assertTrue(store.get(device.id).subscription.getString("endpoint").endsWith("current"));
    }

    @Test public void failedDisplayDoesNotConsumeTheNoticeAndOffWinsBeforeDisplay() {
        var device = store.device(ORIGIN, "made-up-installation");
        store.change(device.id, current -> current.enabled = true);
        String instance = NotificationStore.instance(device);
        String id = UUID.randomUUID().toString();
        long now = Instant.parse("2026-12-28T09:00:00Z").toEpochMilli();
        long ttl = NotificationDisplay.markerTtl(context);
        try {
            store.display(instance, id, now, ttl, () -> { throw new IllegalStateException("Made-up failed display"); });
            fail("Failed display must not be saved as shown");
        } catch (IllegalStateException expected) {
            assertEquals("Made-up failed display", expected.getMessage());
        }
        assertFalse(store.shown(device.id, id, now, ttl));
        String readOnly = UUID.randomUUID().toString();
        store.rememberRead(device.id, java.util.Set.of(readOnly), now, ttl);
        assertFalse(store.shown(device.id, readOnly, now, ttl));
        int[] shown = {0};
        assertTrue(new NotificationStore(context).display(instance, id, now, ttl, () -> {
            assertFalse("Arrival must wait for display to finish", store.shown(device.id, id, now, ttl));
            shown[0]++;
        }));
        assertTrue(new NotificationStore(context).shown(device.id, id, now, ttl));
        assertFalse(store.shown(device.id, id, now + ttl + 1, ttl));
        assertFalse(store.shown("another-device", id, now, ttl));
        assertFalse(store.display(instance, id, now, ttl, () -> shown[0]++));
        store.change(device.id, current -> current.enabled = false);
        assertFalse(store.display(instance, UUID.randomUUID().toString(), now, ttl, () -> shown[0]++));
        assertEquals(1, shown[0]);
    }

    @Test public void aPendingPermissionRequestSurvivesRecreationAndOffClearsIt() {
        var device = store.device(ORIGIN, "made-up-installation");
        store.awaitPermission(device.id);
        assertFalse(new NotificationStore(context).get(device.id).enabled);
        assertEquals(device.id, new NotificationStore(context).takePermission());
        assertNull(store.takePermission());
        store.awaitPermission(device.id);
        store.change(device.id, current -> current.enabled = false);
        store.takePermission();
        assertNull(new NotificationStore(context).takePermission());
    }

    @Test public void olderAndroidRequestsTheDefaultSoundWhileNewerUsesTheChannel() {
        Notification notice = NotificationDisplay.builder(context).setSmallIcon(android.R.drawable.ic_dialog_info).build();
        if (Build.VERSION.SDK_INT < 26) assertEquals(Notification.DEFAULT_SOUND, notice.defaults & Notification.DEFAULT_SOUND);
        else {
            assertEquals(0, notice.defaults);
            assertEquals("othrys-notifications", notice.getChannelId());
        }
    }

    @Test public void trialHasAnIndependentPackageAndCannotUseTheNormalApplicationId() {
        String expected = BuildConfig.NOTIFICATION_TRIAL ? "app.othrys.mobile.notificationstrial" : "app.othrys.mobile";
        assertEquals(expected, context.getPackageName());
    }

    private int settledNoticeCount(NotificationManager manager) {
        String barrier = "test-barrier-" + UUID.randomUUID();
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(context, "othrys-notifications") : new Notification.Builder(context);
        manager.notify(barrier, 0, builder.setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle("Made-up test barrier").build());
        long deadline = SystemClock.elapsedRealtime() + TimeUnit.SECONDS.toMillis(10);
        do {
            var active = manager.getActiveNotifications();
            for (var notice : active) {
                if (barrier.equals(notice.getTag())) {
                    manager.cancel(barrier, 0);
                    return active.length - 1;
                }
            }
        } while (SystemClock.elapsedRealtime() < deadline);
        throw new AssertionError("Notification manager did not process the test barrier");
    }
}
