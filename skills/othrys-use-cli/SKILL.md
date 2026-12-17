---
name: othrys-use-cli
description: Use the plain Othrys CLI for immediate actions and read Titan and task records from files.
user-invocable: false
metadata:
  internal: true
---

# Othrys

Use `othrys --help` for syntax. Pass your assigned `--titan <id>` on actions.

- `othrys task create --title "<work>" --brief "<instructions>" --level simple|medium|hard|premium` saves a task and starts its worker on that dispatch level (premium only when the owner asks, with `--ask "<exact owner words>"`). Without a level or an explicit `--harness`, `--account` or `--model`, the task is saved and its worker does not start; the receipt names `--level`. Add `--no-start` without worker settings to save the title, brief and optional project without starting a worker. The owner can start it later from the card controls. Retrying the same command with the same `--event-id` on the same Titan creates no second card.
- With neither `--project` nor `--folder`, the worker starts in its own scratch folder. `othrys task project <task> --project <name|path>` attaches a project and asks a scratch worker to continue there. A plain folder works as a project. `--base <branch>` starts the task's copy from that branch instead of the project's default branch and makes it the branch the work lands on.
- `othrys send --text "<message>"` sends to Titan. Add `--task <id>` to address a worker. Titan adds `--to-owner` to a task message for the owner; the card shows needs you until the owner replies on it or the task is done or cancelled; worker instructions never clear it; withdraw one sent by mistake with `othrys titan cancel <message id>`. Give `--file <path|->` instead of `--text` to read a message from a file.
- Set `OTHRYS_ACTOR=agent:claude-cli` when running `othrys send` to identify the sender. Titan and worker chats show `via claude-cli`, and the native log records `agent:claude-cli`. Use 1–64 ASCII letters, digits, dots, underscores or hyphens, beginning with a letter or digit.
- `othrys task merge <task> --url <pull-request>` merges a task's pull request with a merge commit once its head is the one Othrys read, and records the merge as yours so its confirmation does not wake you. For a task that lands as a branch, `othrys task merge <task>` fast-forwards its base in the project checkout to the task branch and records the commit. Titan follows the owner’s merge rules in memory.
- `othrys outcome <task> done|cancelled [--note <why>]` sets a task's state; only Titan and the owner may, and `--clear` reopens it.
- `othrys task hide <task>` takes a card off the board and stops its running worker. `othrys task unhide <task>` returns the card and starts nothing; send the task a message to continue its work.
- `othrys task ack <task> <instruction-id> --session <session> --generation '<native-reference>'` records that the assigned worker read that exact instruction. Copy the assignment arguments from its notice or native record; acknowledgement is not completion.
- `othrys titan processed <record-id>...` records that Titan or the owner dealt with those listed updates. It takes only IDs a Titan turn has listed.
- `othrys titan chat` prints the newest 50 owner and Titan messages, with intervening tool notes and markers included. Use `--limit <n>` to change the message count, `--before <n>` for older entries, `--after <n>` for newer ones and `--kinds owner,agent` to see just the conversation. Filters containing only tools or milestones count matching lines instead. Messages contain their full text; use `--expand <pointer>` for a tool note’s full output. Search messages and tool summaries with `grep` on `titans/<titan>/chat/chat.log` under the Othrys home.
- `othrys titan` shows the current Titan. Add `--json` when a script reads a receipt.
- `othrys titan upgrade` starts the same upgrade as `/upgrade` in Titan's chat. Only Titan and the owner may run it. Stable downloads and verifies public release assets. Canary uses the existing GitHub CLI login to download and verify the build for the target commit. If a build is unavailable, Othrys builds locally and reports why. The prepared server and UI activate together after the old server closes. Othrys waits for active turns and tells workers whose background jobs the restart stopped. `--event-id <upgrade id> --now` restarts a prepared upgrade that is waiting for agents, as Restart now in the chat does. Change `upgradeChannel` in settings.json to choose stable or canary; stable can return an ahead checkout only when its commits are published on origin main and the target supports the home format. Tasks and sessions stay in the same home. See `docs/development.md#releases` for refusals and saved local work.

Read a task's `state.md` for its current state (its folder is `$OTHRYS_HOME/projects/<project>/tasks/<task>/`, or `titans/<titan>/ideas/<task>/` with no project; briefs and notices give the exact paths), and `titan.log`, the task's `task.log` and `worker.log` directly for its history, with tail or grep when they are large; the default home is `~/.othrys`. The optional `snapshot.json` is a cached view and may be older than the logs. Each native log has its own line numbers; retain file scope and record IDs, and follow recorded transcript paths for full agent replies. Titan uses `othrys-change-settings` for configuration changes. Use the UI for general task edits.

Workers report through their assigned `worker.log` using `othrys-report-progress`; `reply: <plain text>` wakes Titan and does not count as a final status. A queued receipt is not proof of delivery. Reconcile the saved record before repeating a side effect.

Save documents in `$OTHRYS_HOME/documents/` (default `~/.othrys/documents/`). Copy and fill in the header from `$OTHRYS_HOME/documents/TEMPLATE.md`. Have the assigned worker append `link: <path> <label>` to its `worker.log` so the task's card links to the document.
