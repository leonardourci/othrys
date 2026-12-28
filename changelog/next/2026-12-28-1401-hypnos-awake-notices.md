## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys hypnos --json` includes current sleep protection, notification holding and observation coverage. A gap means no observations, not proof of sleep.

## Internal

- **Hypnos runtime.** Active nights share an owned Mac idle-sleep assertion and hold agent notices through the saved wake time. Reminders still pass.
- **Workspace identity.** Notification holds and notices use the lasting workspace ID, so a rename keeps their wake and release together.
