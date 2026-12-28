## New

Nothing.

## Improved

- **Memory on hand.** Titans and workers receive their saved memory after compaction, and changed lines with their next input.

## Fixed

- **Worker memory.** Shared rules, project and Titan memory reach a worker together, including after Othrys reconnects.
- **Read instructions.** Instructions a worker took during compaction stay read after a restart.

## Upgrade notes

Nothing.

## For agents

- Use the memory text Othrys supplies; later inputs carry changed lines. Workers receive project, shared, then Titan memory within 12000 estimated tokens, with paths for omitted entries. Read a file when its omitted details are needed.

## Internal

- **Memory checkpoints.** Scoped excerpts and source fingerprints track file changes without writing to Markdown on reads.
