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

`holdAgentNotifications({ titanId, until })` is the service connection for Hypnos: `until` is an ISO wake time, or `null` to release. It applies to the Titan's polis, including other Titans there. Only agent notices wait; reminders explicitly configured by the owner pass through. Changing a hold cannot recall messages already handed to a push provider. Released notices preserve their due time and hold history. Delayed notices say “Late” and include their due time. A disconnected receiver must also account for time spent waiting at the provider.

## Delivery and storage

The Othrys server is the sole writer. It atomically saves a versioned notification-owned file under the private home; older servers ignore that folder. Its existing scheduler runs delivery attempts without blocking commands. Per-device attempts are saved before network I/O so a restart continues outstanding work. Accepted deliveries are not retried; an uncertain network failure may be tried again, so receivers must use the notice UUID to replace duplicates without sounding again. This is not exactly-once delivery.

Each home generates its own VAPID pair. No shared Othrys account, Firebase project, relay, paid subscription or imported private key is needed. `web-push` handles standard payload encryption and signing. Only `apps/server/notifications/send.ts` imports it. The server currently accepts subscriptions for Chrome's FCM, Mozilla's Web Push service and Apple's Web Push service; arbitrary endpoints are refused. Native Android needs its receiver; a WebView alone cannot subscribe.

The first request captures the enabled devices of this Othrys installation. Device enrollment is global to the owner's home; Hypnos policy remains per polis. Switching off a device cancels its queued attempts; a request already in flight may still arrive. A 404/410 removes an expired subscription and stops its other queued attempts. Transient network errors, 429 and server errors retry with bounded backoff and honor Retry-After. Permanent refusals and exhausted attempts remain failed in saved delivery records. Eight attempts and a seven-day expiry bound retries. Notice records have 30-day retention, cleaned when the next request is saved; idempotency is retained for that same window. The service never emits full endpoints, decryption secrets or private signing keys in its public receipts.

Push requires the server and provider to be online when sending. Once accepted, delivery to a phone needs internet but not Tailscale. Opening private Othrys and recording a read needs Tailscale again. Force stop, OS power management, revoked permissions, expiry and provider outages can delay or lose a notification. WebKit does not permit silent clearing pushes, so immediate dismissal on every other sleeping browser cannot be promised. See [Data and privacy](data.md#device-notifications).
