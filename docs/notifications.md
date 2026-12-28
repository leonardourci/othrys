# Device notifications

[Back to Othrys](../README.md)

The service saves explicit notices for the owner's enabled devices. It never turns `needs-you` into a phone notification. Browser enrollment and native Android receiving are separate client integrations; the server foundation alone does not subscribe a device or enable phone notifications.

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

Each home generates its own VAPID pair. No shared Othrys account, Firebase project, relay, paid subscription or imported private key is needed. `web-push` handles standard payload encryption and signing. Only `apps/server/notifications/send.ts` imports it. The server currently accepts subscriptions for Chrome's FCM, Mozilla's Web Push service and Apple's Web Push service; arbitrary endpoints are refused. Native Android needs its receiver; a WebView alone cannot subscribe.

The first request captures the enabled devices of this Othrys installation. Device enrollment is global to the owner's home; Hypnos policy remains per polis. Switching off a device cancels its queued attempts; a request already in flight may still arrive. A 404/410 removes an expired subscription and stops its other queued attempts. Requests are validated with the Web Push library before network I/O; an invalid key or request ends with the saved failure reason `invalid-request`, without exposing its contents. Without an HTTP answer, a try consumes no service-refusal attempt and retries until the seven-day expiry, with pauses growing from one minute to at most five minutes. Only 429 and server-error responses consume the eight refusal attempts, and Retry-After is honored. Permanent refusals and exhausted service responses remain failed in saved delivery records. A guarded trial copy excludes the entire `notifications/` folder, including signing keys and enabled devices. Notice records have 30-day retention, cleaned when the next request is saved; idempotency is retained for that same window. The service never emits full endpoints, decryption secrets or private signing keys in its public receipts.

Push requires the server and provider to be online when sending. Once accepted, delivery to a phone needs internet but not Tailscale. Opening private Othrys and recording a read needs Tailscale again. Force stop, OS power management, revoked permissions, expiry and provider outages can delay or lose a notification. WebKit does not permit silent clearing pushes, so immediate dismissal on every other sleeping browser cannot be promised. See [Data and privacy](data.md#device-notifications).
