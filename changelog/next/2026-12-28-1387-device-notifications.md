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
