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

- **Cheaper freeze recording.** The freeze recorder turns the debugger on once per freeze and takes at most two samples; on a fixed 2 s of main-thread work its extra time fell from 490 ms to 306 ms, and with no freeze it costs nothing measurable.
