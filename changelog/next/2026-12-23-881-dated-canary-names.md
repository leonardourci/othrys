## New

Nothing.

## Improved

- **Canaries say when they're from.** A canary is named by when it merged, shown in your time zone in Settings › About, Titan's chat and `othrys --version`.

## Fixed

Nothing.

## Upgrade notes

- If your Othrys is canary.117 or older, the first upgrade to a dated canary builds on your computer instead of using the downloaded build, so it takes longer, and its upgrade line still shows the old canary number. Nothing to do; later upgrades download as before.

## For agents

- Canary versions are `canary-YYYY-MM-DD-HHMM` in UTC, plus `-<short commit>` when two merges share a minute; releases stay `vX.Y.Z`. Order builds by commits, never labels; `othrys --version --json` prints the exact version.

## Internal

- **Build numbers from git.** Android keeps its versionCode from git with the dated label as versionName; a canary Mac app's build number is the merge minute (YYMMDDHHMM, UTC).
