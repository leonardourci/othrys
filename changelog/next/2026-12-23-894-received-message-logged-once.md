## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

Nothing.

## Internal

- **A received message is logged once.** Marking that Titan received a message, or that the queue sent it, writes only the changed field to `titan.log` (about 85 bytes) instead of the whole message again (about 620 bytes for a 400-character message). The release before this one already reads these lines.
