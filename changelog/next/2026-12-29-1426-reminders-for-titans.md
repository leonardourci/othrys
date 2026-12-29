## New

- **Titans hear of schedules.** When you or an agent make, change or delete a schedule, its Titan gets one line about it and can fold related work together.

## Improved

- **Reminders go to the Titan.** A scheduled reminder now wakes its Titan, which acts on it. Your own dentist stays in your calendar.

## Fixed

Nothing.

## Upgrade notes

Reminders you saved keep their times, but no longer notify your devices: the Titan that holds them gets the message.

## For agents

- A schedule with `"kind": "reminder"` is a message to the Titan that holds it. It stays an open update until `othrys titan processed`. To notify a person, use `othrys notify`.

## Internal

- **One updates queue.** Othrys puts its own updates for a Titan in one place, `queueUpdates`, and lint refuses a second one.
