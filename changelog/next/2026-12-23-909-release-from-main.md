## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- A stable release is `pnpm changelog release`, a `release: <version>` pull request into `main`, then the owner's `v<version>` tag on its merge commit, with no release branches. ship-release lists the steps.

## Internal

- **Releases from a tag on main.** A pushed `v*.*.*` tag that matches `package.json` and `main` publishes `changelog/<version>.md` as the release.
