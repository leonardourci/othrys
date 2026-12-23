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

- **A compaction always ends Titan's stop.** A compaction that settled while its release loop was still running, or that ended while Titan was paused, left Titan's stop open and the queue waiting for good; the release now runs once the loop finishes or Titan may run again, and the queue looks again whenever something that blocked it only in memory ends.
