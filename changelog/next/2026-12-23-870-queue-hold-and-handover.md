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

- **The owner's message queue holds only what waits and sends each message once.** Stop and a failed turn hold the queue only while something is queued, and the hold ends with the last queued message, so a message queued while Titan is idle goes at once. A batch handed to Titan is claimed with the same durable `sent` state as messages that waited for a usage limit: `titan queue` and `titan cancel` refuse it until Titan takes it, and it comes back to the queue when Titan is idle again without having taken it. `titan queue <message> --now` no longer takes the message out of the queue before handing it over, which let the recap after a failed turn deliver it a second time. The Queue button and its owner-facing note come with the composer change.
