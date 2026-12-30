## New

Nothing.

## Improved

- **Less left on disk.** Unused app builds and Othrys migration backups now go away automatically.

## Fixed

- **Old runners.** An interrupted agent on an older version now closes once its work settles, so its build can go too.

## Upgrade notes

- Othrys removes its own migration backups after seven healthy running days, across restarts and upgrades. To keep one longer, move it outside `backups/`. Unknown backups stay and are reported.

## For agents

- Unused app builds are removed once no process uses them. Returning to an earlier version rebuilds it from Git.

## Internal

Nothing.
