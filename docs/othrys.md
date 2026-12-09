# Othrys command line

The `othrys` command handles immediate actions. Output is plain text by default. Add `--json` for scripts. Successful receipts go to stdout. Refusals go to stderr and return a nonzero exit status. Use `--help` for syntax.

```sh
othrys serve --titan work
othrys setup --preview
othrys setup check
othrys export --out othrys-export.json
othrys restore othrys-export.json
othrys debug health --titan work --json
othrys titan --titan work
othrys task ack <task> <instruction-id> --session <session> --generation '<native-reference>' --titan work
othrys task create --title "Fix the empty state" --brief "Implement and check the empty state" --project app --titan work
othrys task project <task> --project <name|path> --titan work
othrys send --text "Review the open work" --titan work
othrys send --task <task> --text "Also check mobile" --titan work
othrys answer <task> <question> --text "Use the existing design" --titan work
othrys task close-question <task> <question> --reason "Settled in the pull request" --titan work
othrys task merge <task> --url <pull-request> --titan work
```

`task create` saves the task and starts its worker. Pass an explicit `--harness`, `--account`, `--model`, `--effort`, `--mode`, `--fast` or `--rule` when required. The receipt includes the task ID and whether its worker started. A failed start keeps the task and names the blocker. Configure Titans, columns, dispatch and view settings in the UI or by editing `settings.json` in the home; Titan edits it with the `othrys-change-settings` skill. See [Data](data.md#where-data-lives). Stop a foreground server with Ctrl+C. Use `/upgrade` in Titan's chat, or `othrys titan upgrade`, to upgrade.

`send` addresses Titan by default, or a task's worker with `--task`. Give `--text` or `--file <path|->`. Choose an `--idempotency-key` before the first attempt and reuse the same key and message if the receipt is lost. A queued receipt records acceptance for delivery.

Set `OTHRYS_ACTOR=agent:claude-cli` when running `othrys send` to identify the sender. Titan and worker chats show `via claude-cli`, and the native log records `agent:claude-cli`. Use 1–64 ASCII letters, digits, dots, underscores or hyphens, beginning with a letter or digit.

For a scripted upgrade, pass `--event-id <id>` and reuse it if the receipt is lost.

`setup check` reports project memory files with no matching column, tasks whose columns are missing from `settings.json`, and GitHub repositories listed by more than one column.

`export --out <file>` creates a new JSON file containing `settings.json`, every memory file and the installed Othrys version. The command requires an unused output path. `restore <file>` previews the settings keys that differ and lists the memory files it would overwrite, add or leave alone. Pass `--apply` to replace the settings and write new or changed memory files. Restore validates the exported settings before applying them. If the export came from another Othrys version, restore names both versions and directs you to your Titan. Only the owner and Titan can run these commands.

`task project` attaches an existing task to a project. `task close-question` closes a saved question that no longer needs an answer. `task merge` merges a task's linked pull request with a merge commit.

`answer` records an answer to a saved question and routes it to Titan or the task's worker according to who asked. Titan can identify an owner's answer using `--from-message <id>`.

`task ack` is an acknowledgement-only action for the assigned worker, after it reads the full instruction in its task record. Pass one exact instruction ID and copy the session and native generation reference from the notice or record. The same ID and assignment can be retried after a lost reply or server restart. A different task, worker launch or assignment is refused. It records read receipt only; it does not complete work, approve permissions or infer that a terminal injection succeeded. Hosted native input confirmations continue to record their own receipts. ID-only retries remain ID-only.

## Managed Lavish reviews

Opening an HTML review with `lavish-axi` does not register a listener. To let a worker end its turn while keeping an already-open review available for feedback, arm the review on its own task. Use a new round ID and absolute paths on the Othrys server, which must use the same Lavish state directory and port as the review. Do not run a second foreground or background poll for that page.

```sh
othrys task source lavish <task> <round> --page <absolute-html> --executable <absolute-lavish-axi>
othrys task source list <task> --json
othrys task source read <task> <round> --json
```

The registration receipt alone does not prove the listener has started. Confirm the source is running in `list` and the listener has started in Lavish before reporting that it is listening. Othrys runs one bounded poll outside the worker's turn (up to 24 hours), so the worker can report `waiting:` and finish its turn. A `done:` report or a task outcome stops its source. The same page cannot belong to another unfinished source on that Titan; Lavish also refuses concurrent listeners.

When feedback or an end arrives, Othrys captures the response within its output limit and sends the worker an inbox notice. Read the task log or the source result, acknowledge the exact inbox ID with the notice's `task ack` command, and apply each round once. Reading or acknowledging is not handling. Use the current session and JSON native generation reference from `task source read --json` (or the exact assignment in the notice). Each result includes its sequence.

For a nonterminal feedback round that should continue, write the agent reply to a local file and give the successor a new ID. This publishes the reply, marks the predecessor handled and starts the next poll after the server accepts the reply. Retrying the same registration with the same IDs and reply does not start a second round.

```sh
othrys task source lavish <task> <next-round> --page <absolute-html> --executable <absolute-lavish-axi> --after <round> --sequence <n> --session <session> --generation '<native-reference>' --agent-reply-file <absolute-file>
```

For a final round, including Send & End, an empty End or browser disconnect, handle the captured result and do not re-arm or reopen the page automatically. Send any remaining update in chat or an appropriate reply. `task source handled` retires the round; `task source stop` stops the listener; results already committed to the task log remain owed.

```sh
othrys task source handled <task> <round> <sequence> --session <session> --generation '<native-reference>'
othrys task source stop <task> <round>
```

Results committed to the task log survive a server restart. If a poll stops, is interrupted, exceeds its output limit or fails before its result is committed, its feedback status may be uncertain; a reply can also have uncertain acceptance. Inspect the retained result and Lavish before deciding on recovery; do not automatically repeat a consuming poll or uncertain post. Lavish consumes feedback on poll, and Othrys cannot guarantee delivery of a response that never reached its capture. If managed listening is unavailable, keep a foreground `lavish-axi poll <html-file>` attached to the active worker turn (after confirming no other listener), or hand back the artifact as a static result without claiming that feedback is being monitored.

## Migrate from a Postgres installation

Stop the previous foreground server with Ctrl+C. If you installed its login service, note its port and run `setup --remove` with the old installation's executable before rebuilding. Select the old installation's home for removal and add `--allow-custom-home` if it uses a custom home. Update and build the clone using the install steps in the README. Keep the old home and set `OTHRYS_HOME` to an empty folder before starting the new server. Existing data stays in the old installation. If you installed hooks, run `othrys setup hooks --allow-custom-home` with the new home selected. Use `othrys setup --allow-custom-home --port <previous-port>` to reinstall the login service at the same address.

## Read records and report through files

The default home is `~/.othrys`. Set `OTHRYS_HOME` to select another home. Each Titan has `titans/<titan>/titan.log`, an optional `snapshot.json`, and a `tasks/<task>/` folder containing `task.log`, `worker.log` and the derived `state.md`, the task's current state. Read these files directly with your harness's file tools: `state.md` first, then the logs for history. Logs are authoritative; the snapshot is a cached view and may be older or absent. Each native log numbers its own lines, so keep record IDs with their file scope rather than treating a line number as a global cursor. Follow recorded transcript paths for complete agent replies.

Use the UI or `settings.json` for configuration, and the UI for general task edits. Reconcile saved instructions and delivery receipts before retrying a send. Acknowledge instructions with `othrys task ack`.

Only the assigned worker appends to its `worker.log`, one complete line per update:

```text
note: Investigated the failing flow
needs-you: Which of the two designs should I use?
blocked: The required account cannot sign in
link: https://example.com/result Result
reply: ask-port It listens on port 8080
done: Implemented and verified the requested behavior
```

A request sent with `othrys send --task <task> --needs-reply` is followed until the worker answers it with `reply: <request-id> <answer>` on that task. It falls due 120 seconds after the end of the turn that took it. Othrys uses the saved turn records, so a restart or unrelated turn leaves that time in place. Othrys then sends one reminder asking for the answer, even if the worker is busy with other work. Titan gets one unanswered update if delivery attempts for the request or reminder are exhausted, the worker that read the request is replaced, or the reminder's turn ends unanswered for 120 seconds. A held, waiting or done task, an open question or permission request and an interrupted worker pause follow-up. A request never expires.

A `note` updates the latest card line; running and idle come from the worker session. `needs-you` saves a question for Titan, which answers it with `othrys answer`. `blocked` records an obstacle, `link` attaches a result, and `done` reports completion to Titan. `waiting: <what> [until <ISO time or minutes>]` declares a wait outside the worker's control; it lasts until the worker's next line. Titan rechecks it at its `until` time or 4 hours after the line, whichever is sooner, then every 4 hours. Only Titan and the owner mark a task done or cancelled, with `othrys outcome`; a worker's line, a merged pull request or green checks never do. Follow the task brief's landing rules before reporting done. Do not edit server-owned records.

The routine helper handles worker updates within the accepted instructions. Worker `done`, `needs-you` and `blocked` reports, finished findings, work ready for review, failures and owner questions go to Titan, which tells you in your main chat in one plain line per outcome with full supplied links. Only chores the accepted instructions already cover, such as rerunning checks or answering an in-scope worker question, and unchanged waits stay quiet: they wake nobody, and Titan reads them once on its next turn, newest first within 2,000 characters with a count of the rest. The helper marks a review that changed nothing and did nothing as silent, and Titan never hears of it. Each resumed helper turn includes recent entries from your conversation with Titan that the helper has yet to receive in an accepted turn. A fresh helper conversation gets the recent window again. A report the helper turns into an owner outcome reaches Titan only as that outcome, ahead of routine updates.

Worker `done`, `needs-you`, `blocked` and `reply` lines, unanswered requests, reports sent to Titan and helper outcomes are Titan's until it records them processed with `othrys titan processed <record-id>...`. A completed turn or a `NO_REPLY` clears nothing. Each ordinary Titan turn lists them with their record ID and sender, including after a restart: those no completed turn has shown come first, worker reports are cut to 400 characters and helper outcomes to 600, the list stops near 3,000 characters and counts the rest. The command refuses an ID no turn has listed and clears exactly the IDs it names. Processing is Titan's own statement that it dealt with the update; Othrys does not check what it did. A helper batch that fails leaves its reports with Titan the same way.

Each helper batch carries, for every task it grants, the entries saved since the helper's last outcome on that task, oldest first: at most 20, each cut to 220 characters, without the turn activity that the task's `state.md` already shows. The helper reads `state.md` for the task's current state and goes to the logs only for older history. The helper can read the Titan and task records and transcripts in its grant. It can read a whole file or a line range, use `tail -n` for the last lines or `tail -n +<N>` to start at line N, and use `grep` to search one granted file at a time. The grant excludes recursive search, pipes and output redirection. A Claude helper session runs without the hooks in Claude settings files, so a hook such as RTK's cannot rewrite its `grep` before the grant checks it.

A helper batch that fails, times out or returns unreadable output goes back to Titan. After two consecutive agent failures, Othrys sends all work to Titan for 5 minutes. Once the pause ends, the helper tries one batch. Each failed try doubles the pause up to an hour, and a successful batch clears it. Interruptions such as an Othrys restart preserve the failure count. `othrys debug health` shows the pause under `helper.cooldown`, and the log records a `helper.cooldown` warning when the pause starts or extends.

## Isolated checks

Use a temporary `OTHRYS_HOME` for trials. When portless is installed, use `OTHRYS_HOME=<temporary-dir> portless <unique-name>.othrys othrys serve` and the URL it prints. Otherwise use `--port 0`. Setup changes hooks, skills or the login service beyond the selected home; use `--preview` to inspect those targets. On server startup after an upgrade, Othrys replaces its own old global CLI skill links with `othrys-use-cli`, preserving custom skills. Titan refreshes its shipped skills before each turn and removes the old settings skill name.
