---
name: othrys-settings
description: Use when changing Othrys settings or board columns for the owner. Look up the setting in the schema, edit settings.json, and confirm that Othrys applied the change.
user-invocable: false
metadata:
  internal: true
---

# Change a setting

Edit settings with your file tools in `"${OTHRYS_HOME:-$HOME/.othrys}/settings.json"`. Read the schema path with `jq -r '."$schema" // empty' "${OTHRYS_HOME:-$HOME/.othrys}/settings.json"`. If the key is missing, the schema is `settings.schema.json` at the top of the Othrys checkout that runs the server; the next settings write adds the key.

1. Read the key's schema entry, including its allowed forms, default, `affects` and `requires`. For example, run `jq '.properties.titans.additionalProperties.properties.reviewMinutes' "$schema"` or `jq '.properties.projects.additionalProperties.properties.merge' "$schema"` with the schema path in `schema`. The schema does not describe each dispatch rule field: follow the shape of the rules already in `dispatch`, and `setup check` names a field it refuses.
2. Check the current value and its prerequisites. If a prerequisite needs a separate change the owner has yet to authorize, ask in chat before editing. Apply authorized changes together so the file stays valid. If the requested value is already effective, report it as already set.
3. Re-read the file before saving and edit only the authorized keys. If the file changed during your edit, start from its current contents and resolve any conflicting change before saving.
4. Find the corresponding new entry in `settings-changes.jsonl` in the same home. Match actor `file` and the requested before and after values. A new Titan or column can be logged as one object. Run `othrys setup check --titan <id>` and look for a `settings` issue. If the edit was refused, report the issue and correct only the part your edit introduced. Othrys keeps the last valid settings in use.

## Columns

A column is `projects.<name>`, the same name as its memory file `memory/projects/<name>.md`.

- Attach a column to a Titan by adding the Titan's id to its `titans` list, and detach it by removing the id; a column no Titan lists keeps its settings.
- Use `repo` for the local repository folder and `github` for the `owner/repo` entries that route pull requests. A repository claimed by multiple columns cannot route pull requests automatically.
- For a merge policy change, set the owner's choice of `owner`, `titan` or `auto`. Ask if the request leaves that choice open.
- Column order, widths, folds and groups are board layout; arrange them in the UI.
