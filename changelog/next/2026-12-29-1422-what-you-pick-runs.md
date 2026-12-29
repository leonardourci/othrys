## New

Nothing.

## Improved

- **Your account list has the last word.** Take an account off a Titan's list and whoever runs on it goes on with another at its next message, with one line that says so.
- **The composer names the account on a phone too.** It stands under the model, and it is the one that takes your next message.

## Fixed

- **What you pick is what runs.** Any account you pick for a Titan or worker takes the next message, also one outside the list. If it cannot run, the page says why at once.
- **A worker keeps its model when it changes account.** Moving only the account no longer puts it back on the default model and effort.
- **One Titan can move another.** Your words in any Titan's chat are enough, so you never have to repeat them in the other one.

## Upgrade notes

Nothing.

## For agents

- `othrys send --task <task> --account <account>` keeps the worker's model and effort; add `--once` for an account outside your list when the owner asked for it.
- `othrys titan agent --titan <id>` moves another Titan with the owner's words from any Titan's chat.

## Internal

- **One rule for which agent runs.** The server and the composer ask the same function for a Titan's and a worker's agent.
