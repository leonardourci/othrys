## New

Nothing.

## Improved

- **Titan hears what changed after every upgrade.** When Othrys starts on a newer build, however it got there, each Titan gets the changes meant for agents in one short message, on canary as well as stable. No more finding out by surprise.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- After an upgrade, a message in the Titan's chat lists the new For agents changes, or points to `othrys changelog --agents --last-upgrade` when there are many. Tell a running worker only the change it needs for what it is doing now.
- `othrys changelog` reads the running build's own changelog; `--since <version>` and `--agents` work as before, and `--last-upgrade` shows only what the last upgrade brought.

## Internal

- **No more GitHub release reading.** `server/changelog/last-start.ts` compares each start's `changelog.json` with the previous start's in `changelog-last-start.json`; `release-notes.ts` and `notes-notice.ts` are gone, and the History grouping is shared by the page and the command.
