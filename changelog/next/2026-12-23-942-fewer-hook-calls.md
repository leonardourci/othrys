## New

Nothing.

## Improved

- **Fewer hook calls.** Othrys no longer runs a hook around every tool call. In a Claude Code test with 12 tool calls, hook calls fell from 28 to 6.

## Fixed

- **No lost reports in color.** Sessions started with `FORCE_COLOR` show up again; their hook reports used to be rejected.
- **No borrowed pull requests.** A card no longer links a pull request that a command only mentioned in a file it edited.

## Upgrade notes

- Codex asks you to review one changed hook: run `/hooks` in Codex. Claude Code needs nothing.

## For agents

Nothing.

## Internal

Nothing.
