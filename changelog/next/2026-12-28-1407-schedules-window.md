## New

- **Schedules window.** Set reminders or start workers by the clock, with recent runs and the next start in one window.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys schedule --preview` resolves local dates without saving; write receipts include the schedule list, and entry links open `/titan/<id>/?schedule=<uuid>`.

## Internal

- **Schedule page.** Schedules use the shared clock input and formatting, and schedule changes arrive through the resumed feed.
