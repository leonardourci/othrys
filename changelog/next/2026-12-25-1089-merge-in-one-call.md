## New

Nothing.

## Improved

- **Merging takes one call.** `othrys task merge` marks a draft ready, waits up to five minutes for running checks and says what holds it back.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys task merge` can take five minutes while checks run, so give it that long. A pull request into another branch than usual needs `--into <branch>`.

## Internal

Nothing.
