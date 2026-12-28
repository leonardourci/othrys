## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- Use `othrys notify --id <uuid> --title "<title>" --body "<text>" --task <task>` for an explicit device notice; reuse its ID on retry, and remember that queued means saved, not displayed.

## Internal

- **Device notification service.** A shared sender saves explicit notices, enabled devices and delivery attempts for the browser and Android integrations.

- **Notice timing.** One display rule applies the five-minute lateness threshold on the receiving device and keeps Hypnos's morning mark separate.

- **Offline notices.** Network failures retry until expiry, with pauses capped at five minutes; only service refusals consume the attempt limit.

- **Trial isolation.** Guarded copies leave notification keys and devices behind.
