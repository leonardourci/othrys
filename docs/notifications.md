# Device notifications

[Back to Othrys](../README.md)

The service saves explicit notices for the owner's enabled devices. It never turns `needs-you` into a phone notification. Browsers and the Android app enroll from Settings over the installation’s HTTPS address. The Android app receives natively; its WebView is not the push receiver.

## Enable this browser

Open your HTTPS Othrys address, open Settings → Access, turn on “Notifications on this device” and allow the browser’s notification prompt. Press “Send a test notice” to queue a notice only for this device; it opens Othrys without opening a task or schedule. On iPhone or iPad, first add Othrys to the Home Screen and open it there. Android Chrome and supported desktop browsers can enroll directly. The Mac shell directs you to the browser for enrollment.

The switch combines the browser’s permission, its actual subscription and the server’s saved device. Opening Othrys with permission still granted restores a missing notification worker or subscription automatically. Choosing Off remains saved locally even if the server cannot confirm removal; opening or returning to Othrys retries that cleanup. Browser storage removal also removes that local choice. Enabling the browser and the native app on one phone enrolls two receivers, so both alert. OS settings decide lock-screen previews.

The test status waits for the receiving browser worker or Android app to confirm that its display call completed. Only that local confirmation says “Test notice arrived”; it survives reopening Settings and is separate from a read marker. After 20 seconds, an accepted push names Google, Apple, Mozilla or Microsoft and explains how to reopen the receiver if arrival is unconfirmed. An unavailable receipt check remains unconfirmed; an offline sender still trying or a permanent sending failure is reported separately. Only a confirmed arrival shows the system-settings suggestion when nothing appeared. These checks run for the latest test while Settings is open, and a later arrival updates the same view. Provider acceptance does not mean a person saw the notice. Android needs the app update for display receipts; an older app stays unconfirmed.

The service worker handles notifications only. It caches no app files, handles no fetches and never serves a page during an upgrade. Its own stable script address is served without caching. Every push produces a visible notification, including a plain “Open Othrys to see the update” fallback when data cannot be read. Repeated notice IDs replace the same notification without another alert where the platform supports it; a repeated notice that was dismissed can reappear silently. Duplicate/read markers are UUIDs, timestamps and whether the worker confirmed display, kept in browser storage for 30 days, cleaned on later marker writes. Storage denial removes that extra duplicate protection.

A press focuses an existing Othrys window and changes its address inside the running page, also while text is unsent or the connection is down. The target opens once the connection returns. Composer text and comments stay in the shared draft store; open queued-message edits stay with their chat in memory and reappear when returning. If a message leaves the queue meanwhile, changed edit text goes to the composer. All existing windows share a five-second focus-and-answer deadline. A window that stays silent after being focused can be reopened; no answering window means the browser opens one. The authenticated page marks the notice read and opens its task in its current Titan. A removed task shows a plain unavailable message. Unknown or expired notification entries show their message once and leave the address; an uncertain opening keeps its entry for retry. Schedules enter through `/titan/<id>/?schedule=<uuid>`; the schedules window consumes that parameter with history replacement once it opens the entry. Until that window exists, the Titan still opens safely. Other connected pages close that ID’s displayed notice. A sleeping browser reconciles reads when Othrys next opens; cross-device dismissal cannot be immediate everywhere because classic Web Push must always display a notification.

## Enable the Android app

Connect the app to the HTTPS Othrys address, open Settings → Access and use the same switch and test button. Android 13 and later asks for notification permission. The embedded UnifiedPush distributor uses Google Play Services, encrypted Web Push and this installation's VAPID identity. No Firebase project, Othrys account, shared key or relay is involved. This version needs Google Play Services; choosing an external distributor is not implemented. If permission or the notification channel is blocked, allow Othrys in Android settings. An older shell without the receiver still directs you to the browser.

The app persists a device ID, On/Off choice and subscription per HTTPS origin and Othrys installation. Registration and enrollment recover on return. A changed subscription reaches Othrys through the authenticated page connection; if private Othrys is unreachable then, enrollment catches up on return. The notification-only bridge accepts the connected HTTPS origin's main frame and leaves Capacitor's unrestricted bridge removed. Display never opens the WebView or fetches a private page. A press reuses the running page for same-origin targets or retains its private one-use tap token through connecting and logging in. Composer drafts keep their existing storage and navigation behavior.

Native duplicate/read markers survive process death for 30 days and are cleaned on later marker writes. A read or dismissed ID does not alert again; a failed display remains eligible for retry. Pending targets stay until the page acknowledges opening. Off unregisters the receiver and removes the server device. App-data removal deletes local choices and keys. Android's preview setting decides whether text is shown on a secure lock screen; the notification supplies a generic public preview when sensitive content is hidden. Read reconciliation uses the page connection; sleeping devices catch up on return.

Both receiver implementations use the constants and labels in `apps/server/notifications/display-policy.json`. The browser formats through `display.ts`, and Android uses its native date formatter in the shell's `notifications/` folder. Their controlled-clock tests cover one minute, exactly five minutes, the next local day and a clock slightly behind. No OS display code estimates arrival in the sender.

## Agents and schedules

```sh
othrys notify --id <uuid> --title "Ready to try" --body "Open the trial on this task" --task <task>
```

A worker's own task is the default. Use `--schedule <id>` to target a schedule. The command always records an agent notification; it has no option to pretend to be a user-set reminder. Reuse the UUID and content after an uncertain answer. A changed request with the same ID is refused. The receipt says `queued` or `held`, meaning saved rather than displayed. With no enabled devices at request time, the notice stays in the Othrys inbox; enrolling a device does not deliver older notices to it.

Schedules import `notify` from `#notifications/notifications.service.ts`:

```ts
await notify({
  titanId,
  id: occurrenceNotificationId,
  title,
  body,
  source: 'reminder',
  target: { kind: 'schedule', id: scheduleId },
  dueAt: originalDueAt,
})
```

`id` is a stable UUID. `dueAt` is an optional ISO timestamp; reminders supply their original due time. Targets are typed task or schedule IDs, never arbitrary URLs. Task targets must belong to the sending Titan. The target and notification ID travel in the encrypted payload. The browser/native integration uses the notification ID to acknowledge reading and open the saved target after authentication. Receipt status never claims an OS displayed or a person read a notice.

`holdAgentNotifications({ titanId, until })` is the service connection for Hypnos: `until` is an ISO wake time, or `null` to release. It applies to the Titan's workspace, including other Titans there. Holds and notices use the lasting workspace UUID, created by the first notice or night, so renaming the workspace changes neither. A damaged identity falls back to the name and is logged without refusing a notice or reminder. Home-level Hypnos reconciliation may pass `{ workspaceId, until }` instead, using its already-known UUID to release a workspace after its last Titan leaves. Only agent notices wait; reminders explicitly configured by the owner pass through. Changing a hold cannot recall messages already handed to a push provider. The sender preserves reminder due times and hold history without adding display labels. Agent payloads have no due time; a Hypnos-held notice keeps its morning mark. The receiving service worker, native Android receiver or Mac display uses `notificationTiming` in `apps/server/notifications/display.ts` with its own clock: below five minutes after due time it adds nothing; from five minutes it adds “Late, due 09:00”, including the due date when it was another day on that device. A held agent notice instead says “Waited for the morning”. This covers push-provider or offline-phone delays as well as server downtime. A schedule’s own “started late” record is separate.

## Delivery and storage

The Othrys server is the sole writer. It atomically saves a versioned notification-owned file under the private home; older servers ignore that folder. Its existing scheduler runs delivery attempts without blocking commands. Per-device retry deadlines are saved before network I/O so a restart continues outstanding work; service-refusal and network-failure counts are saved with the result. Accepted deliveries are not retried; an uncertain network failure may be tried again, so receivers must use the notice UUID to replace duplicates without sounding again. This is not exactly-once delivery.

Each home generates its own VAPID pair. No shared Othrys account, Firebase project, relay, paid subscription or imported private key is needed. `web-push` handles standard payload encryption and signing. Only `apps/server/notifications/send.ts` imports it. The server currently accepts subscriptions for Chrome's FCM, Mozilla's Web Push service, Apple's Web Push service and Edge's hosts under `notify.windows.com`; arbitrary endpoints are refused. Native Android needs its receiver; a WebView alone cannot subscribe.

The first request captures the enabled devices of this Othrys installation. Device enrollment is global to the owner's home; Hypnos policy remains per polis. Switching off a device cancels its queued attempts; a request already in flight may still arrive. A 404/410 removes an expired subscription and stops its other queued attempts. Requests are validated with the Web Push library before network I/O; an invalid key or request ends with the saved failure reason `invalid-request`, without exposing its contents. Without an HTTP answer, a try consumes no service-refusal attempt and retries until the seven-day expiry, with pauses growing from one minute to at most five minutes. Only 429 and server-error responses consume the eight refusal attempts, and Retry-After is honored. Permanent refusals and exhausted service responses remain failed in saved delivery records. A guarded trial copy excludes the entire `notifications/` folder, including signing keys and enabled devices. Notice records have 30-day retention, cleaned when the next request is saved; idempotency is retained for that same window. The service never emits full endpoints, decryption secrets or private signing keys in its public receipts.

Push requires the server and provider to be online when sending. Once accepted, delivery to a phone needs internet but not Tailscale. Opening private Othrys and recording a read needs Tailscale again. Force stop, OS power management, revoked permissions, expiry and provider outages can delay or lose a notification. WebKit does not permit silent clearing pushes, so immediate dismissal on every other sleeping browser cannot be promised. See [Data and privacy](data.md#device-notifications).
