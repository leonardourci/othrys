## New

Nothing.

## Improved

- **A folder for every run.** Each run of a schedule keeps its own log, and `schedule.json` reads from the top: title, times, next run, instructions.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- Read `schedule.json` in a schedule's folder first, then `runs/<date>-<time>--<run id>/run.log` for one run. Older runs stay in `schedule.log`. See docs/data.md.

## Internal

- **Short schedule logs.** A step of a run no longer repeats the instructions in `schedule.log`; the version before reads the short line too.
