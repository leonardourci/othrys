## New

Nothing.

## Improved

- **Closed tasks clean up after themselves.** Packages, builds, temp files and pushed clones go once a task is closed; anything that exists only here stays.

## Fixed

Nothing.

## Upgrade notes

- Tasks you closed before are cleared up too, slowly, starting 10 minutes after the upgrade. Run `othrys clean` first to see what goes.

## For agents

- A closed task loses its temp folder, packages, builds and clones its remote has in full. Push or save what should stay; a reopened task installs its packages again.

## Internal

Nothing.
