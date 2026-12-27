## New

- **Memory before compaction.** Titans save lasting preferences before their context fills up, then compact between turns with your messages first.

## Improved

Nothing.

## Fixed

- **One line per pass.** Saving and compaction share one chat milestone, including a compaction retried after a restart.

## Upgrade notes

Nothing.

## For agents

- For an automatic Titan pass, read bounds with `othrys titan inscribe start --key <key>`, finish or fail that pass and end with `NO_REPLY` unless the owner joins.
- Othrys requests it at 85% of reported context use; workers keep ordinary compaction.

## Internal

- **Restart recovery.** Automatic passes keep their filling ID, reuse runner outcomes and retry interrupted compaction without another pass.
