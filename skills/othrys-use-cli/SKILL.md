---
name: othrys-use-cli
description: Use the plain Othrys CLI for immediate actions and read Titan and task records from files.
user-invocable: false
metadata:
  internal: true
---

# Othrys

Use `othrys --help` for syntax. Pass your assigned `--titan <id>` on actions.

- `othrys task create --title "<work>" --brief "<instructions>"` saves a task and starts its worker. With neither `--project` nor `--folder`, the worker starts in its own scratch folder. `othrys task project <task> --project <name|path>` attaches a project and asks a scratch worker to continue there. A plain folder works as a project. `--base <branch>` starts the task's copy from that branch instead of the project's default branch and makes it the branch the work lands on.
- `othrys send --text "<message>"` sends to Titan. Add `--task <id>` to address a worker, and `--needs-reply` there when the worker owes an answer in a `reply:` line naming the instruction ID (set it yourself with `--idempotency-key`). Give `--file <path|->` instead of `--text` to read a message from a file.
- Set `OTHRYS_ACTOR=agent:claude-cli` when running `othrys send` to identify the sender. Titan and worker chats show `via claude-cli`, and the native log records `agent:claude-cli`. Use 1–64 ASCII letters, digits, dots, underscores or hyphens, beginning with a letter or digit.
- `othrys task ask <task> --to owner --question "<question>"` records a question for the owner.
- `othrys answer <task> <question> --text "<answer>"` answers a saved question. Titan relaying an owner decision identifies its source with `--from-message <id>`.
- `othrys task close-question <task> <question> --reason "<why>"` closes a saved question that no longer needs an answer.
- `othrys task merge <task> --url <pull-request>` merges a task's pull request with a merge commit once its head is the one Othrys read, and records the merge as yours so its confirmation does not wake you. Add `--from-message <owner-message-id>` to cite saved owner approval without first answering a Merge question. Othrys rechecks approval before submitting to GitHub and refuses if that approval was withdrawn while it read the evidence. For a task that lands as a branch, `othrys task merge <task>` fast-forwards its base in the project checkout to the task branch and records the commit; only the owner, or Titan under Titan merge or with `--from-message <owner-message-id>`, may.
- `othrys outcome <task> done|cancelled [--note <why>]` sets a task's state; only Titan and the owner may, and `--clear` reopens it.
- `othrys task hide <task>` takes a card off the board and stops its running worker. `othrys task unhide <task>` returns the card and starts nothing; send the task a message to continue its work.
- `othrys task permission <task> <request> allow|deny [--reason <why>]` answers a hosted worker's pending permission request. Find its ID in the task's `task.log`. Agents cannot allow their own requests. When allowing a request that includes questions, pass the answers with `--answer <json>`.
- `othrys task ack <task> <instruction-id> --session <session> --generation '<native-reference>'` records that the assigned worker read that exact instruction. Copy the assignment arguments from its notice or native record; acknowledgement is neither completion nor permission approval.
- `othrys titan processed <record-id>...` records that Titan or the owner dealt with those listed updates. It takes only IDs a Titan turn has listed.
- `othrys titan` shows the current Titan. Add `--json` when a script reads a receipt.
- `othrys titan upgrade` starts the same upgrade as `/upgrade` in Titan's chat. Only Titan and the owner may run it. Stable downloads and verifies public release assets. Canary uses the existing GitHub CLI login to download and verify the build for the target commit. If a build is unavailable, Othrys builds locally and reports why. The prepared server and UI activate together after the old server closes. Othrys waits for active turns and tells workers whose background jobs the restart stopped. `--event-id <upgrade id> --now` restarts a prepared upgrade that is waiting for agents, as Restart now in the chat does. Change `upgradeChannel` in settings.json to choose stable or canary; stable can return an ahead checkout only when its commits are published on origin main and the target supports the home format. Tasks and sessions stay in the same home. See `docs/development.md#releases` for refusals and saved local work.

Read `$OTHRYS_HOME/titans/<titan>/tasks/<task>/state.md` for a task's current state, and `titan.log`, `tasks/<task>/task.log` and `worker.log` directly for its history, with tail or grep when they are large; the default home is `~/.othrys`. The optional `snapshot.json` is a cached view and may be older than the logs. Each native log has its own line numbers; retain file scope and record IDs, and follow recorded transcript paths for full agent replies. Titan uses `othrys-change-settings` for configuration changes. Use the UI for general task edits.

Workers report through their assigned `worker.log` using `othrys-report-progress`. A queued receipt is not proof of delivery. Reconcile the saved record before repeating a side effect.
