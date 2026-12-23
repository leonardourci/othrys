## New

Nothing.

## Improved

Nothing.

## Fixed

- **A broken saved changelog no longer stops Othrys from starting.** If `changelog-last-start.json` in the home cannot be read or written, Othrys logs it and starts anyway.

## Upgrade notes

Nothing.

## For agents

Nothing.

## Internal

- **A release tag waits for main's Tests.** The Release workflow refuses a tag whose commit is not yet on `refs/othrys/canary`, so a tag pushed before main's Tests passed cannot publish an untested build.
