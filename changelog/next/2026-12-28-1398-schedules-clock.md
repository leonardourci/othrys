## New

- **Schedules by the clock.** Save reminders or workers that run once, hourly, daily or on chosen weekdays. They keep running with every window closed. Turning one on or changing its time starts from that moment; reminders still ring while workers are paused.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- Use `othrys schedule --id <uuid> --save '<json>'`, `--enabled on|off`, `--move-to <titan>` and `--delete`. Lists show 50 runs; `--before <run-uuid>` loads older ones. See docs/othrys.md for definitions.

## Internal

- **Schedule recovery.** Native journals save run and task IDs before dispatch. Cached tails isolate broken entries, keep recent runs and preserve pending requests across restart.
