## New

Nothing.

## Improved

- **Closed tasks give their folder back.** Work that never landed is saved first, and the card has the one command that brings it back.

## Fixed

- **Files Git ignores survive a removed copy.** A `.env` written only there now waits in the task's own folder, and the next task no longer gets it.

## Upgrade notes

- Copies of tasks you closed before are saved and removed too, slowly, starting 10 minutes after the upgrade. Run `othrys clean` first to see which.

## For agents

- A closed task loses its copy. Unlanded work is saved under `refs/othrys/discarded/<task>`, ignored files under `from-copy` in the task's folder; its card says how to get them back.

## Internal

Nothing.
