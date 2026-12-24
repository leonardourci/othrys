## New

- **Finished tasks give disk space back.** Packages and builds leave a task's folder when its Done card is hidden. Your work stays; `node_modules` will not be missed.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

- The first start after this upgrade also clears the folders of tasks that finished earlier. To keep them, set Hide Done cards to Off before upgrading.

## For agents

- A reopened task may need its packages installed again. The `task.cleanup` lines in the server log say what each cleanup freed, kept or skipped.

## Internal

Nothing.
