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

- **Quota reads after a clock change.** When the system clock had moved back since an account was last read, a forced refresh or a dispatch read could use the kept reading instead of reading again. It now reads.
