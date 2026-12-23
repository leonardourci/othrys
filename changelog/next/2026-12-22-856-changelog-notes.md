## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- Every pull request adds one note in `changelog/next/`: open the draft, run `pnpm changelog new <words>`, then replace `Nothing.` in each section where the pull request changes something.
- `pnpm lint:fix` puts a note's sections in order and fixes its spacing; the `Changelog` check fails a pull request without a note of its own.

## Internal

- **A changelog note for every pull request.** Notes live in `changelog/next/`, take their sections from `changelog/template.md` and are checked in CI by `pnpm changelog check`, which `pnpm changelog release` later joins into a version file.
