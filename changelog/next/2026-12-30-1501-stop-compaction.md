## New

Nothing.

## Improved

Nothing.

## Fixed

- **Stop keeps waiting messages queued.** A message waiting behind a memory save stays queued after Stop and reaches Titan once when sent again.
- **Stop catches an idle save.** A quota reset cannot revive a compaction or its waiting messages after you stopped them.

- **Compaction stops waiting.** A save that ends without finishing no longer leaves its compaction command waiting forever.

## Upgrade notes

Nothing.

## For agents

Nothing.

## Internal

- **Compaction regression coverage.** Queue tests run for agent, account and pause changes, with Stop checked during saving, compaction and quota refusal.
