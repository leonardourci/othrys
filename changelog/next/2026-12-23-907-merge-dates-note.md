## New

Nothing.

## Improved

- **Changes carry the day they landed.** Merging a pull request through Othrys dates its changelog note to the merge day, so What's new and the release notes show when it landed.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys task merge` dates the changelog note to today (UTC) in one commit, then waits up to 5 minutes for its checks. If told "its checks are still running, run task merge again", rerun it later; a refusal leaves the pull request open.

## Internal

- **Dating through the GitHub API.** The note moves in one GitHub API commit on the head branch, and `pnpm changelog date <number>` runs the same step by hand.
