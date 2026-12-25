## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys-vitals when --cpu 4 --memory 6G --name "Tests" -- <command>` runs a command once that much is free and ends with its exit code; `othrys-vitals line` shows what waits and for what.

## Internal

- **Heavy work can wait its turn.** `othrys-vitals` starts a job when the computer has room, first come, first served. Othrys does not use it yet.
