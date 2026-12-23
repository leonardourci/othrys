## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

Nothing.

## Internal

- **A task's messages can wait for its worker.** `othrys task send <task> --queue` keeps a message until the worker has finished what it is doing; then the task's queued messages go in the owner's order, a command alone. A task Stop or a failed worker turn holds them until the owner writes to the task again, and `othrys task queued` edits, moves, sends now or removes one. The Queue button and its owner-facing note come with the composer change.
