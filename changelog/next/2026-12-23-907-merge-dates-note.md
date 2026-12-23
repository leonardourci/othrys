## New

Nothing.

## Improved

- **Changes carry the day they landed.** Merging a pull request through Othrys moves its changelog note to the merge day first, so What's new and the release notes list each change on the day it actually landed.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys task merge` now dates the pull request's changelog note to today in UTC with one commit, then waits up to 5 minutes for the checks on that commit. If it answers "its checks are still running, run task merge again", run it again later; any refusal leaves the pull request open and unmerged.

## Internal

- **Dating through the GitHub API.** `server/changelog/merge-date.ts` moves the note with one Git Data commit on the head branch (the fork's for a fork); `pnpm changelog date <number>` runs the same step by hand, and `githubApi` can send a JSON body.
