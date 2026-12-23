## New

Nothing.

## Improved

Nothing.

## Fixed

- **Usage waits when the vendor asks.** A rate-limited account keeps its last numbers, says when Othrys asks again, and is not read before then, even after a restart.

## Upgrade notes

Nothing.

## For agents

- **Next read time.** `othrys usage` gives `nextReadAt` for an account the vendor asked to wait, and `--refresh` does not read it before then.

## Internal

Nothing.
