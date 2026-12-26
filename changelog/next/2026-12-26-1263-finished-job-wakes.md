## New

Nothing.

## Improved

Nothing.

## Fixed

- **A finished job wakes its agent.** An agent no longer sleeps on when a long job it left running in tmux ends, even when the job's folder is gone.

## Upgrade notes

Nothing.

## For agents

- `OTHRYS_TASK` is set in every worker's shell, and a tmux session you start has your `OTHRYS_` variables. A job that sets its own `OTHRYS_HOME` must send with yours.

## Internal

Nothing.
