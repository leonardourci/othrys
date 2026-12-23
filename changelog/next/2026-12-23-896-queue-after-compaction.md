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

- **Queued messages go right after a compaction.** Messages queued behind `/inscribe-compact` waited until something unrelated changed once the compaction had settled; the queue now looks again the moment it settles.
