## New

Nothing.

## Improved

- **Decisions reach the card.** Agents now say with every report whether it is a decision, a learning, what is next or an update, so Activity can list each.
- **Follow-ups read the short version first.** A new agent on a finished card starts with its decisions and learnings, not its whole history.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys task note`, `reply`, `status done|needs-you|blocked` and Titan's `othrys send --task` need `--about decision`, `learning`, `next` or `update`; without it they are refused. `waiting` and `link` do not.
- `othrys task activity <task> --about decision,learning,next` lists what was decided, learned and left to do on a card; without `--about`, everything its Activity shows.

## Internal

Nothing.
