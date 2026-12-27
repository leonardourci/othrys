## New

Nothing.

## Improved

Nothing.

## Fixed

- **Sending a worker to another account works.** `othrys send --task` now takes an account, harness, model and effort, and moves the worker with its waiting messages.

## Upgrade notes

Nothing.

## For agents

- `othrys send --task <task> --account <account> --text <message>` moves a working or idle worker to that account; `--harness`, `--model` and `--effort` are optional. Waiting messages go with it.

## Internal

Nothing.
