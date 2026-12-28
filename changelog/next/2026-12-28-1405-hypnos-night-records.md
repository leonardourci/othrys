## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- Use `othrys hypnos --night <id> --decision` or `--result` with a stable `--event-id`; missing details are saved with gaps. `--catch-up` reads reports and native work. See `docs/hypnos.md`.

## Internal

- **Night reports.** Hypnos saves decisions and results and derives catch-up from existing task history.
- **Sleep protection.** An active night retries a failed Mac inhibitor on a later tick, at most once a minute.
