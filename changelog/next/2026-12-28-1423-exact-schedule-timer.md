## New

Nothing.

## Improved

- **Schedules wait quietly.** Othrys sets one timer for the next due moment instead of looking every minute. It checks its watch only when it is time.

## Fixed

- **A clock you set.** When you set the computer's clock forward, schedules that became due start within a minute.

## Upgrade notes

Nothing.

## For agents

Nothing.

## Internal

- **Distant moments.** A schedule more than 24 days away waits in parts, since Node fires a longer timer at once.
