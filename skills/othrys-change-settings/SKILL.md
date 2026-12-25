---
name: othrys-change-settings
description: Use when changing Othrys settings or project configuration for the owner. Look up the setting in the schema, edit settings.json, and confirm that Othrys applied the change.
user-invocable: false
metadata:
  internal: true
---

# Change a setting

Edit settings with your file tools in `"${OTHRYS_HOME:-$HOME/.othrys}/settings.json"`. Read the schema path with `jq -r '."$schema" // empty' "${OTHRYS_HOME:-$HOME/.othrys}/settings.json"`. If the key is missing, the schema is `settings.schema.json` at the top of the Othrys checkout that runs the server; the next settings write adds the key.

1. Read the key's schema entry, including its allowed forms, default, `affects` and `requires`. For example, run `jq '.properties.titans.additionalProperties.properties.reviewMinutes' "$schema"` or `jq '.properties.projects.additionalProperties.properties.merge' "$schema"` with the schema path in `schema`. The schema does not describe each dispatch rule field: follow the shape of the rules already in `dispatch`, and `setup check` names a field it refuses.
2. Check the current value and its prerequisites. If a prerequisite needs a separate change the owner has yet to authorize, ask in chat before editing. Apply authorized changes together so the file stays valid. If the requested value is already effective, report it as already set.
3. Note the current end of `settings-changes.jsonl` in the same home. Re-read `settings.json` before saving and edit only the authorized keys. If the file changed during your edit, start from its current contents. Ask the owner before overwriting a conflicting change to the same key.
4. Run `othrys setup check --titan <id>` with the same home selected and look for a `settings` issue. If the edit was refused, report the issue and correct only the part your edit introduced. Othrys keeps the last valid settings in use. Confirm the change using a new entry after the recorded end of `settings-changes.jsonl`. Match actor `file`, the setting path, and the before and after values. A new Titan or project can be logged as one object. If the line has yet to appear, report that application is unconfirmed.

## Projects

The project `projects.<name>` stores its memory in `projects/<name>/memory.md`.

- Attach a project by adding the Titan ID to the project's `titans` list. Detach it by removing that ID. An unattached project keeps its settings.
- Use `repo` for the local repository folder and `github` for the `owner/repo` entries that route pull requests. A repository claimed by multiple projects cannot route pull requests automatically.
- For a merge policy change, set the owner's choice of `owner`, `titan` or `auto`. Ask if the request leaves that choice open.
- Use `othrys-arrange-columns` to order and group projects.

## Poleis

`poleis.<name>` names the `folders` of one polis and the `accounts` its agents may use. A task's folder decides its polis, and a folder no polis lists uses the polis of its Titan, so name one in `titans.<id>.polis` for every Titan (without it a Titan is in `shared`). With no `poleis` in the file, any registered account may be used anywhere. Run `othrys dispatch --project <name>` before and after a change to see the polis and its accounts.

- Change a polis's accounts or folders only when the owner asks: they are the owner's own limit.
- Use the names already in `titans.<id>.polis` and `memory/poleis/<polis>.md`.
- Register an account under `accounts` before naming it in a polis. A name that is not registered is refused with the valid ones. An account in no polis is used by no agent, and removing one with `othrys account remove` takes it out of its poleis.
- A folder is absolute or under `~` and covers everything inside it. The same folder in two poleis, or one inside another polis's folder, is refused. `othrys setup check` lists a folder that does not exist.
- `icon` and `color` are optional and only for the page. `othrys setup check` lists one the page does not have, with the ones it has.
- `othrys polis --new --name <name> --accounts <account,...>` with optional `--folders`, `--icon` and `--color` makes a polis, and `othrys polis --name <name>` with those flags changes one. `--folders` and `--accounts` replace the whole list; for one folder or account use `--add <folder or account>` or `--drop <folder or account>`, which keep the others. Rename a polis only with `--rename <new name>`, which moves its Titans and its memory file too, and remove one without Titans with `--remove`. `othrys polis --name <name> --attach <project>` lets a second polis work on a project, on its own accounts, and `--detach <project>` takes it off; tasks that started keep their polis. The command runs the same checks as an edit and says what it refused. `othrys help polis` lists the icons and colors.

## Dispatch levels and a Titan's agents

Worker starts pick their model from the level named with `--level` and their account from the polis. The Titan's own agent and the Settings preview still use `rules`. Titan's own session and its helper use the accounts of the Titan's polis. When the account chosen for Titan leaves that polis, Titan runs on one that is in it and Othrys posts one chat message saying so.

- `dispatch.levels` may contain `simple`, `medium`, `hard` and `premium`; their names, descriptions and default models are fixed in Othrys, and a level left out runs on those defaults. There is no default level. A level you set needs one `effort` an agent knows (a model that lacks it runs at its nearest lower one, or its lowest) and at least one entry in `models` (harness, model and an optional account), in preference order; it replaces the defaults for that level. Do not give a model its own effort; it is ignored. Run `othrys dispatch` before and after a change to see each level, its effort, its models, the efforts each takes and which one starts now.
- `dispatch.helper` is the routine helper of every Titan: `auto`, or one `effort` and `models` in order like a level. While it is set, each Titan's own `titans.<id>.helper` is not read.
- `titans.<id>.helper` is `auto`, one agent, or a level's shape: one `effort`, which each model runs at or the nearest it takes, and `models` in order (harness, model and an optional account), of which the first that can start runs. The helper cannot be turned off; an `off` left in the file reads as `auto`.
