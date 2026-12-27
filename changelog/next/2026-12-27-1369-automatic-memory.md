## New

- **Memory before compaction.** Titans save lasting preferences before their context fills up, then compact between turns with your messages first.

## Improved

Nothing.

## Fixed

- **One line per pass.** Saving and compaction share one chat milestone, including a compaction retried after a restart.

## Upgrade notes

Nothing.

## For agents

- Othrys starts inscribe at 85% of a Titan's reported window. Read bounds with `othrys titan inscribe start --key <key>`, finish or fail the pass, then `NO_REPLY` unless the owner joins. Workers keep ordinary compaction.

## Internal

- **Restart recovery.** Automatic passes keep their filling ID, reuse runner outcomes and retry interrupted compaction without another pass.
