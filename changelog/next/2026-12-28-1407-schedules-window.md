## New

- **Schedules window.** Open the clock to set reminders or start workers on a schedule, see recent runs and change what happens next. A reminder needs one field; late, skipped and failed runs show their reason and task. A new entry starts at the next whole hour, and a time you pick stays put and says so when it passes.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys schedule --preview` resolves a local date and time in the computer timezone without saving it. Saving, switching and deleting a schedule also return the Titan's schedules and the timezone. Entry links open `/titan/<id>/?schedule=<uuid>`.

## Internal

- **Schedule page.** The resumed home feed carries schedule changes. Tonight and schedules share browser clock input and formatting. A shared calendar and time field keep the same controls on desktop and phone.
