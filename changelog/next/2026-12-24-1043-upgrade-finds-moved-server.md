## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

- Canary installs: take this build before the folders move. An install that skips it refuses the later upgrade until you run `git pull` and `pnpm build` in the Othrys folder and restart it.

## For agents

Nothing.

## Internal

- **Room to move the server.** An upgrade now finds a version's server in `apps/server/` as well as in `server/`, and each build carries its own example settings.
