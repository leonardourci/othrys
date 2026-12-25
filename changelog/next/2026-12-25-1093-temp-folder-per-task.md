## New

Nothing.

## Improved

- **A temp folder per task.** Workers now keep scratch files in one folder per task, so it is clear what belongs to whom.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- Each task has a temp folder of its own, set as `TMPDIR` and named in the worker's instructions. Put scratch folders there and keep results elsewhere: it goes away with the task.

## Internal

Nothing.
