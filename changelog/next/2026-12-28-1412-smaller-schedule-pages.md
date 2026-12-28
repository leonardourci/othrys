## New

Nothing.

## Improved

- **Lighter schedule pages.** Open pages keep only list summaries; an entry's history loads when you open it.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- Schedule listings and write receipts send the latest run per entry and five Recent runs, without saved requests; use `--id` or `--before` for history.

## Internal

- **Payload size.** A WebSocket regression limits twenty schedules with fifty long-request runs each to a 128 KB schedule page.
