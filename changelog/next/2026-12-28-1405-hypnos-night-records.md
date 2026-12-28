## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `--state` accepts `done` or `open`; omitted state is saved with a gap and appears in Open unless the task is done. Damaged report lines are retained; later reports continue. See `docs/hypnos.md`.

## Internal

- **Night reports.** Hypnos records decisions and results, keeps reporting past damaged lines, and lists unfinished results in catch-up.
- **Sleep protection.** An active night retries a failed Mac inhibitor on a later tick, at most once a minute.
