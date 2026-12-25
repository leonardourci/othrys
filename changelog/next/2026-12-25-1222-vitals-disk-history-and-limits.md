## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys-vitals --json` carries `self`: the cores, memory and written bytes of the program itself. Each point of `othrys-vitals history --points 300 --json` carries `disk`.

## Internal

- **The computer program remembers the disk for ever.** Hours of older days keep how much of it was in use.
- **The computer program stays small.** A check fails when it uses more than 2% of a core or 40 MB of memory.
