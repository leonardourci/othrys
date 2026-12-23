## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- A stable release is now `pnpm changelog release`, a `release: <version>` pull request into `main`, and the owner's `v<version>` tag on its merge commit; ship-release lists the steps. There are no release branches.

## Internal

- **Releases from a tag on main.** The Release workflow runs on a pushed `v*.*.*` tag, checks it against `package.json`, `main` and `changelog/<version>.md`, and publishes that file as the release; `pnpm changelog release` also bumps `package.json` and dates each note by its merge commit.
