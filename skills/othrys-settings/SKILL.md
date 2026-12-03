---
name: othrys-settings
description: Use when changing any Othrys setting or board column (project) for the owner, such as a Titan's helper or recheck interval, dispatch rules or accounts, allowed hosts, logs, a column's repo, GitHub links, Titans, landing or merge rule. Covers where settings.json and its schema are, looking a key up with jq, checking what it affects and requires, editing the file and confirming the change.
user-invocable: false
metadata:
  internal: true
---

# Change a setting

Every setting lives in `$OTHRYS_HOME/settings.json` (default `~/.othrys/settings.json`); you edit it with your own file tools and Othrys applies a valid edit at once. Its `$schema` key is the path of `settings.schema.json`, which describes every key: `jq -r '."$schema"' $OTHRYS_HOME/settings.json` prints it.

1. Find the key in the schema with `jq`, such as `jq '.properties.titans.additionalProperties.properties.reviewMinutes' <schema>` or `jq '.properties.projects.additionalProperties.properties.merge' <schema>`. Read its `type`, `enum`, `minimum`, `maximum`, `default` and `description`.
2. Read its `affects` and `requires` before you change it, and change what it requires first, in the same edit when you can. A column's `landing`, `merge`, `copy` and `startCommand` need its `repo`; `merge: auto` needs `landing: pr`.
3. Edit only the keys the owner's ask names; leave every other key as it is. `global` holds what every Titan shares, `titans.<id>` one Titan's own settings, `dispatch` and `accounts` the heads dispatch, and `projects.<name>` the board columns.
4. Confirm the change: the newest lines of `$OTHRYS_HOME/settings-changes.jsonl` name each key you changed with actor `file`, and `othrys setup check --titan <id>` lists no `settings` item. If the edit was refused, `setup check` names the key and why, and the last valid settings stay in use until you fix it.

## Columns

A column is `projects.<name>`, the same name as its memory file `memory/projects/<name>.md`.

- Attach a column to a Titan by adding the Titan's id to its `titans` list, and detach it by removing the id; a column no Titan lists keeps its settings.
- Give it `repo`, an absolute folder, for copies, pull request follow-up and a merge rule, and `github`, `owner/repo` entries, so pull requests find it. Each repository belongs to one column.
- `merge` is the owner's free choice: `owner` (the owner merges), `titan` (you merge once every check is green) or `auto` (Othrys merges by itself once every check is green). Set the one the owner names, and ask the owner when the ask does not say.
- Column order, widths, folds and groups are board layout; arrange them in the UI.
