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

For an interactive review, open the HTML in Lavish. An Othrys-hosted assigned worker can arm one round with `othrys task source lavish <task> <round> --page <absolute-html>` (new round ID). The server must have Lavish with `poll --owner` on its PATH and share the review's state/port. Keep one owning task per page and check the official bare `lavish-axi` session listing for the canonical file and no competing listener before registering. Registration and `task.source.started` in task.log do not prove listening. Only report `waiting:` and end the turn after the official listing confirms the exact canonical file and opaque `listener` label from the registration receipt or saved poll argv in task.log (specific to the Titan/task/round, not a global page reservation). Do not fore/background-poll that review yourself or mark the task done while listening. If the result already arrived, process it instead.

An inbox notice names a captured round. Read its `task.source.result` and instruction in task.log, then acknowledge the exact inbox ID with the supplied `task ack` command. Read acknowledgement is not handling. Apply each round once; copy the exact session and native generation reference from the notice or saved `card.replied` notice. To continue a nonterminal round, write a reply to an absolute file, use a new round ID and the same page with `--after <round> --sequence <n> --session <session> --generation '<native-reference>' --agent-reply-file <absolute-file>` on the arm command. Retry unchanged IDs and reply if necessary. Verify the `task.source.lavish.published` receipt and the successor receipt's exact listener label before ending the turn.

When no further round is wanted (including Send & End or browser disconnect), apply final feedback and run `othrys task source lavish-handled <task> <round> <sequence> --session <session> --generation '<native-reference>'`. Never reopen automatically. Use `othrys task source lavish-stop <task> <round>` to stop an outstanding managed listener; this is not Lavish End. Committed results remain owed; interruption, overflow or missing reply receipt can leave uncertain effects. A hold defers starts/delivery, not capture by an already-running listener. Never blindly replay. If managed listening is unavailable, use a foreground poll only after a known rejected/no registration or a previously confirmed poll stopped and its owner label disappeared, with retained facts and a successful listing from the matching live Lavish server confirming no other listener. If a registration may still be starting (even after stop), listing failed or server is offline, or ownership/reply acceptance is uncertain, report static/unmonitored or ask Titan instead of racing another poll.
