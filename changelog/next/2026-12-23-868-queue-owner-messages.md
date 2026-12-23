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

- **Queued messages for Titan, server side.** `othrys send --queue` saves an owner message that waits until Titan has finished its turn; all waiting messages then go together, in order, in Titan's next turn, a `/command` alone. Stop, Stop everything and a failed turn hold the queue until Resume, a retry or the next message, and queued messages can be edited, moved, sent at once or removed and survive restarts. The composer UI follows separately.
