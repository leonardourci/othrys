## New

- **Set deslop up from what it finds in your project.** Settings shows the commands and checks it would use, and you accept or change them first.

## Improved

- **Keep deslop's settings out of the repository.** Choose "Only on this computer" when you set a project up, and nothing in it changes.

## Fixed

- **Two changes to one deslop file no longer fight.** When the file changes while you type, saving keeps the other change and adds only yours.

## Upgrade notes

Nothing.

## For agents

- `othrys deslop --set-up --project <name>` takes the accepted file with `--configuration <json>`; `--on-this-computer` saves it under `~/.deslop` instead of starting a task.

## Internal

Nothing.
