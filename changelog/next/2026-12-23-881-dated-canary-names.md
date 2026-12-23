## New

Nothing.

## Improved

- **Canaries say when they're from.** A canary build is named by when it merged and shows that time in your own time zone in Settings › About, the upgrade line in Titan's chat and `othrys --version`, instead of a count. Your Mac and Android apps keep updating in order. No more counting canaries.

## Fixed

Nothing.

## Upgrade notes

- If your Othrys is canary.117 or older, the first upgrade to a dated canary builds on your computer instead of using the downloaded build, so it takes longer, and its upgrade line still shows the old canary number. Nothing to do; later upgrades download as before.

## For agents

- Canary versions are now `canary-YYYY-MM-DD-HHMM` in UTC, with `-<short commit>` when two merges share a minute; releases stay `vX.Y.Z`. Order builds by their commits, never by comparing labels. `othrys --version --json` prints the exact version; the plain output starts with the local time.

## Internal

- **Build numbers from git.** The Android versionCode keeps its formula, counting first-parent merges since the last release tag from git, with the dated label as versionName; a Mac app built from a canary keeps the next patch as its version and the merge minute (YYMMDDHHMM in UTC) as its build number.
