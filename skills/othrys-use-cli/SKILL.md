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
- `othrys task merge <task> --url <pull-request>` merges a task's pull request with a merge commit once its head is the one Othrys read, and records the merge as yours so its confirmation does not wake you. For a task that lands as a branch, `othrys task merge <task>` fast-forwards its base in the project checkout to the task branch and records the commit; only the owner, or Titan under Titan merge or with `--from-message <owner-message-id>`, may.
- `othrys outcome <task> done|cancelled [--note <why>]` sets a task's state; only Titan and the owner may, and `--clear` reopens it.
- `othrys task ack <task> <instruction-id> --session <session> --generation '<native-reference>'` records that the assigned worker read that exact instruction. Copy the assignment arguments from its notice or native record; acknowledgement is neither completion nor permission approval.
- `othrys titan processed <record-id>...` records that Titan or the owner dealt with those listed updates. It takes only IDs a Titan turn has listed.
- `othrys titan` shows the current Titan. Add `--json` when a script reads a receipt.
- `othrys titan upgrade` starts the same upgrade as `/upgrade` in Titan's chat; only Titan and the owner may. It backs up the home, restarts the server once no agent is mid-turn, and tells workers whose background jobs the restart stopped. `--event-id <upgrade id> --now` restarts a built upgrade that waits for agents at once, as Restart now in the chat does.

Read `$OTHRYS_HOME/titans/<titan>/tasks/<task>/state.md` for a task's current state, and `titan.log`, `tasks/<task>/task.log` and `worker.log` directly for its history, with tail or grep when they are large; the default home is `~/.othrys`. The optional `snapshot.json` is a cached view and may be older than the logs. Each native log has its own line numbers; retain file scope and record IDs, and follow recorded transcript paths for full agent replies. Titan uses `othrys-change-settings` for configuration changes. Use the UI for general task edits.

Workers report through their assigned `worker.log` using `othrys-report-progress`. A queued receipt is not proof of delivery. Reconcile the saved record before repeating a side effect.

## Lavish review feedback

For an interactive review, open the HTML in Lavish, then register its listener with `othrys task source lavish <task> <round> --page <absolute-html> --executable <absolute-lavish-axi>`. The server must share the review's Lavish state and port. Use a unique round ID. Confirm `othrys task source list <task> --json` shows the source running and Lavish shows a listener before reporting `waiting:` and ending your turn. Do not also poll that page yourself or mark the task done while it is listening.

An inbox notice names a captured result. Read the task log and `othrys task source read <task> <round> --json`, acknowledge the exact instruction with the supplied command, and apply each round once. For another nonterminal feedback round, write your reply to an absolute file and register a new round with the same page and executable plus `--after <round> --sequence <n> --session <session> --generation '<native-reference>' --agent-reply-file <absolute-file>`. Use the claim from the read receipt or notice. Reuse the same ID on retry; this records handling of the predecessor, publishes the reply and starts the next listener.

For terminal feedback (including Send & End or browser disconnect), process any final feedback, then run `othrys task source handled <task> <round> <sequence> --session <session> --generation '<native-reference>'`. Do not re-arm or reopen automatically. Use `othrys task source stop <task> <round>` to stop an outstanding listener; results already committed remain. A stopped, interrupted or overflowed poll, or a reply without an acceptance receipt, may have uncertain delivery. Inspect what was retained before deciding on recovery; never blindly replay. If managed listening is unavailable, keep the foreground Lavish poll attached to the active turn, only when no other listener owns that review; otherwise report a static result, not active monitoring.
