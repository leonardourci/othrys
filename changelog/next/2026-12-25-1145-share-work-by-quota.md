## New

Nothing.

## Improved

- **New work goes where there is room.** A start weighs the 5 hours, the week and the agents already at work, so a batch no longer empties one account.
- **A polis keeps its only account.** Work from elsewhere gets only what that polis could not use before the reset.
- **See when an account runs out.** The usage window shows the 5 hours and the week of each account, how fast they go, and in red when one is empty before its reset.
- **Titan hears before an account runs empty.** Hours ahead when it can, with the tasks on that account and the ones that have room, so it can move work in time.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- The receipt of `othrys task start` and `othrys dispatch` says in `why` which account was taken, what it has left and how many agents are there. Leave `--account` out, so that a batch spreads by itself.
- `othrys usage` gives for each window `timeLeft` in percent, `hours` for its length, `perHour` in percent and `emptyAt` when it runs out before its reset.
- A start's `warnings` say when more agents are on an account than fit until its reset. `othrys task send <task> --harness <harness> --account <account> --text "<text>"` moves a task that is still working.

## Internal

Nothing.
