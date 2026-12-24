## New

Nothing.

## Improved

- **Titan hears what changed after every upgrade.** When Othrys starts on a newer build, each Titan gets the changes meant for agents in one short message, on canary and stable.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- After an upgrade, the Titan's chat lists the new For agents changes, or points to `othrys changelog --agents --last-upgrade` when there are many. Tell a running worker only the change it needs now.
- `othrys changelog` reads the running build's own changelog, and `--last-upgrade` shows only what the last upgrade brought; `--since <version>` and `--agents` work as before.

## Internal

- **No more GitHub release reading.** Each start compares its `changelog.json` with the previous start's in `changelog-last-start.json` instead of reading GitHub releases.
