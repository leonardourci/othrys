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

- **Folder migration cleanup on used homes.** `pnpm migrate-projects-as-folders cleanup` accepts task logs that grew since the migration and the derived state files, joins runtime log links that still point into old folders, and refuses and lists anything else, stopping on a file that exists only in the old place.
