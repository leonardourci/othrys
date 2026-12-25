## New

- **Cards say what happens next.** A quiet card names what it waits for and until when, what blocks it, or what stopped it; "Idle" now means nothing is planned.

## Improved

- **Red means something went wrong.** Only a blocked worker, a failed turn and a dead agent are red; a stop by you or Titan is gray.

## Fixed

- **A worker that failed says so.** A card whose agent stopped on an error or died no longer reads "Idle".
- **The yellow number is yours alone.** An update that Titan missed no longer shows on a card as if it needed you.
- **The Oracle's list holds still.** While you type, its rows wait for the answer and change once, so a click lands on the row you meant.

## Upgrade notes

Nothing.

## For agents

- Task status words are now `waiting`, `blocked`, `finished`, `stopped` and `idle` where every quiet worker read `idle` or `ended`.
- `task.json` says `waiting` when a worker has started and no agent works; `working` now always means an open turn.

## Internal

Nothing.
