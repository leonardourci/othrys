## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys-vitals line start|front|remove <id>` and `line before <id> <other id>` change a job that waits in the line; a removed job runs nothing and its `when` ends with 75.

## Internal

- **The line can be reordered.** A waiting job can start now, move ahead or be taken out, by command or from another of your computers. Othrys does not use it yet.
