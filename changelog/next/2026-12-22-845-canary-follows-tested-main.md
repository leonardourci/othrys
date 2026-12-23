## New

Nothing.

## Improved

- **Canary waits for green tests.** On canary, `/upgrade` and the upgrade check take a main commit only after its full tests and server build pass.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

Nothing.

## Internal

- **Canary ref.** After a merge, `refs/othrys/canary` moves to main once its full tests and server build pass; until the ref exists, canary follows main.
