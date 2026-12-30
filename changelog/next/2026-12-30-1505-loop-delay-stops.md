## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `loopPeakMs` in `message.hops` log lines and `loopDelayMaxMs` in `process` lines no longer miss a stop of the server that ends or begins around a sample.

## Internal

- **Freeze test.** It passes on the first try again: the loop delay it checks could lose the stop it had just caused.
