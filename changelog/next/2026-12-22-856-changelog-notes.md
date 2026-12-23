## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- Every pull request adds one note in `changelog/next/`: after opening the draft, run `pnpm changelog new <words>` and replace `Nothing.` in each section it changes.
- `pnpm lint:fix` orders a note's sections and fixes its spacing; the `Changelog` check fails a pull request without its own note.

## Internal

- **A changelog note for every pull request.** Notes live in `changelog/next/`, are checked in CI by `pnpm changelog check` and joined into a version file by `pnpm changelog release`.
