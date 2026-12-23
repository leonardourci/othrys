## New

Nothing.

## Improved

- **Canary waits for green tests.** On the canary channel, `/upgrade` and the upgrade check follow main only after that commit's full tests and server build passed, so a broken main stays on GitHub instead of reaching your computer.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

Nothing.

## Internal

- **Canary ref.** After every merge the full tests run on main, and `refs/othrys/canary` moves forward to that commit once they and the server build pass; until the ref exists, canary follows main.
