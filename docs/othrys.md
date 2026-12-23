# Othrys command line

The `othrys` command handles immediate actions. Output is plain text by default. Add `--json` for scripts. Successful receipts go to stdout. Refusals go to stderr and return a nonzero exit status. Use `--help` for syntax.

```sh
othrys serve --titan work
othrys setup --preview
othrys setup check
othrys export --out othrys-export.json
othrys restore othrys-export.json
othrys debug health --titan work --json
othrys changelog --since v0.3.0 --agents
othrys titan --titan work
othrys task ack <task> <instruction-id> --session <session> --generation '<native-reference>' --titan work
othrys task create --title "Fix the empty state" --brief "Implement and check the empty state" --level medium --project app --titan work
othrys task project <task> --project <name|path> --titan work
othrys send --text "Review the open work" --titan work
othrys titan chat --limit 20 --titan work
othrys titan chat --before <n> --titan work
othrys titan chat --after <n> --kinds agent,tool --titan work
othrys titan chat --expand <file@offset+length> --titan work
othrys send --task <task> --text "Also check mobile" --titan work
othrys task merge <task> --url <pull-request> --titan work
othrys task hide <task> --reason "Dropped for now" --titan work
othrys task unhide <task> --titan work
```

`changelog` prints the latest release notes from GitHub. `--since <version>` prints every release after that version instead, and `--agents` keeps only each release's `For agents` section.

`task create` saves the task and starts its worker. For `task create` and `task start`, pass `--level simple|medium|hard|premium` (premium needs `--ask` with the owner's words) or choose a `--harness`, `--account` or `--model`. Without either choice the start fails with `missing level for dispatch`. Use `--effort` and `--fast` to adjust the choice. `othrys dispatch --level <level>` shows the pick without starting anything, and `othrys help dispatch` lists its flags. With `--behind`, the level applies if the task cannot queue and needs its own worker. The receipt includes the task ID and whether its worker started. A failed start keeps the task and names the blocker. Configure Titans, columns, dispatch and view settings in the UI or by editing `settings.json` in the home. Dispatch levels and a Titan's `use` list are set only in `settings.json`. Titan edits it with the `othrys-change-settings` skill. See [Data](data.md#where-data-lives). Stop a foreground server with Ctrl+C. Use `/upgrade` in Titan's chat, or `othrys titan upgrade`, to upgrade. The gift beside the Othrys name opens What's new. When a newer Othrys is out, New for you offers Upgrade with the changes it would install; below that it lists the installed changes you have not seen yet on any Titan. History lists every change by release or by day. A dot on the gift means either is waiting.

`send` addresses Titan by default, or a task's worker with `--task`. Give `--text` or `--file <path|->`. Choose an `--idempotency-key` before the first attempt and reuse the same key and message if the receipt is lost. A queued receipt records acceptance for delivery. A message to Titan joins the turn it is running; with `--queue` it waits until Titan has finished everything it is doing, including an inscribe and the compaction after it, and then every queued message goes in one turn, in order, while a `/command` goes alone. Stop, a pause or a failed turn holds the queue until Resume, a retry or the owner's next message. `othrys titan queue <message>` edits a queued message (`--text`), moves it (`--before <message>` or `--last`) or sends it at once (`--now`); `othrys titan cancel <message>` removes it. Titan adds `--to-owner` to a task message addressed to the owner. Its card shows needs you with that text until the owner replies on the card or the task is done or cancelled; worker instructions never clear it. Titan withdraws a message it sent to the owner with `othrys titan cancel <message id>`: the card stops showing needs you for it, and the message stays in history, marked stopped. The owner waiting list is derived from each card's latest unanswered message to the owner, appears in every Titan wake, and wakes Titan again every four hours while the message remains unanswered.

Set `OTHRYS_ACTOR=agent:claude-cli` when running `othrys send` to identify the sender. Titan and worker chats show `via claude-cli`, and the native log records `agent:claude-cli`. Use 1–64 ASCII letters, digits, dots, underscores or hyphens, beginning with a letter or digit.

For a scripted upgrade, pass `--event-id <id>` and reuse it if the receipt is lost.

`setup check` reports project memory files with no matching column, tasks whose columns are missing from `settings.json`, and GitHub repositories listed by more than one column.

`export --out <file>` creates a new JSON file containing `settings.json`, every memory file and the installed Othrys version. The command requires an unused output path. `restore <file>` previews the settings keys that differ and lists the memory files it would overwrite, add or leave alone. Pass `--apply` to replace the settings and write new or changed memory files. Restore validates the exported settings before applying them. If the export came from another Othrys version, restore names both versions and directs you to your Titan. Only the owner and Titan can run these commands.

`task project` attaches an existing task to a project. `task merge` merges a task's linked pull request with a merge commit.

`task hide` takes a card off the board and stops its running worker. The board has no hidden-card list or restore control. Use `othrys task unhide <task>` or ask Titan to run it. The command also restores Done cards that aged out of the board and remain in History and the Oracle. Restoring a card starts no work. Send the task a message or have Titan send it work to continue.

`task ack` is an acknowledgement-only action for the assigned worker, after it reads the full instruction in its task record. Pass one exact instruction ID and copy the session and native generation reference from the notice or record. The same ID and assignment can be retried after a lost reply or server restart. A different task, worker launch or assignment is refused. It records only that the worker read the instruction. Hosted native input confirmations continue to record their own receipts. ID-only retries remain ID-only.

## Migrate from a Postgres installation

Stop the previous foreground server with Ctrl+C. If you installed its login service, note its port and run `setup --remove` with the old installation's executable before rebuilding. Select the old installation's home for removal and add `--allow-custom-home` if it uses a custom home. Update and build the clone using the install steps in the README. Keep the old home and set `OTHRYS_HOME` to an empty folder before starting the new server. Existing data stays in the old installation. If you installed hooks, run `othrys setup hooks --allow-custom-home` with the new home selected. Use `othrys setup --allow-custom-home --port <previous-port>` to reinstall the login service at the same address.

## Read records and report through files

The default home is `~/.othrys`. Set `OTHRYS_HOME` to select another home. Each Titan has `titans/<titan>/titan.log` and an optional `snapshot.json`. Each task has a folder, `projects/<project>/tasks/<task>/` or, with no project, `projects/ideas/tasks/<task>/` (older ones: `titans/<titan>/ideas/<task>/`), containing `task.log`, `worker.log` and the derived `state.md`, the task's current state; the task's brief names the exact paths. Read these files directly with your harness's file tools: `state.md` first, then the logs for history. Logs are authoritative; the snapshot is a cached view and may be older or absent. Each native log numbers its own lines, so keep record IDs with their file scope rather than treating a line number as a global cursor. Follow recorded transcript paths for complete agent replies.

Use the UI or `settings.json` for configuration, and the UI for general task edits. Reconcile saved instructions and delivery receipts before retrying a send. Acknowledge instructions with `othrys task ack`.

Only the assigned worker appends to its `worker.log`, one complete line per update; background jobs send their completion through `othrys send` and never write this log:

```text
note: Investigated the failing flow
needs-you: Which of the two designs should I use?
blocked: The required account cannot sign in
link: https://example.com/result Result
reply: It listens on port 8080
done: Implemented and verified the requested behavior
```

A `reply: <plain text>` line sends its text to Titan and wakes it. It does not count as a final status. Before an idle turn ends, its latest line must be `done`, `needs-you`, `blocked` or `waiting`, written since that turn started. An untimed wait also explains later silent turns. A later `note`, `link` or `reply` cancels a declared wait and leaves the turn needing a fresh final status. Othrys reminds the worker once when a turn ends without one, then alarms Titan after four minutes and every ten minutes while the idle turn stays unexplained. Each alarm includes its count; from the third, Titan must inspect the worker's transcript and processes before nudging it.

A `note` updates the latest card line; running and idle come from the worker session. `needs-you` sets a plain status on the card and wakes Titan. Any later worker line clears that status. The next message to the worker, from Titan or the owner, also clears it. `blocked` records an obstacle, `link` attaches a result, and `done` reports completion to Titan. `othrys task status <done|waiting|needs-you|blocked> "<text>" [--until <ISO time or minutes>]`, `othrys task note`, `othrys task link` and `othrys task reply` append the matching line for the worker's own task, or the task `--task` names, and refuse, with a hint, an unknown status, empty text, an `--until` that is neither an ISO time nor a number of minutes, or an `--until` beside text that already says `until`; appending the line by hand is equivalent. `waiting: <what> [until <ISO time or minutes>]` declares a wait outside the worker's control; it lasts until the worker's next line. While the worker is idle, Titan rechecks it at its `until` time or 4 hours after the line, whichever is sooner, then every 4 hours. Once that time has passed, `state.md`'s `latest:` line for the wait ends with `(overdue since <time>)`. A running turn postpones the recheck without resetting its deadline. Only Titan and the owner mark a task done or cancelled, with `othrys outcome`; a worker's line, a merged pull request or green checks never do. Othrys rechecks a stopped worker's `done` report at the configured review interval unless the task has at least one open pull request and every open pull request is ready for review with successful, finished checks. Linked pull request checks wake Titan when the current head's workflow has been queued or waiting for approval for 20 minutes, or in progress for 45 minutes from its run start. Pending checks with no active workflow wake Titan after 20 minutes from the current head's first observation. A new head, workflow run or rerun attempt uses its own clock. Othrys repeats overdue alerts every 20 minutes while checks are pending. Workflow timing survives restarts and unrelated pull request updates. A failed workflow read keeps check and comment updates available and pauses timing alarms until a successful read. A restart can reset the timing of repeat alerts. Follow the task brief's landing rules before reporting done. Do not edit server-owned records.

If concurrent pushes prevent Othrys from verifying which head the checks belong to, the card keeps its last verified check summary and continues to receive comment and title updates. Readiness requires a stable read, so scrutiny of a worker's `done` report continues until verification recovers.

The routine helper handles worker updates within the accepted instructions. Worker `done`, `needs-you` and `blocked` reports, finished findings, work ready for review and failures go to Titan, which tells you in your main chat in one plain line per outcome with full supplied links. Only chores the accepted instructions already cover, such as rerunning checks, and unchanged waits stay quiet: they wake nobody, and Titan reads them once on its next turn, newest first within 2,000 characters with a count of the rest. The helper marks a review that changed nothing and did nothing as silent, and Titan never hears of it. Each resumed helper turn includes recent entries from your conversation with Titan that the helper has yet to receive in an accepted turn. A fresh helper conversation gets the recent window again. A report the helper turns into an owner outcome reaches Titan only as that outcome, ahead of routine updates.

Worker `done`, `needs-you`, `blocked` and `reply` lines, reports sent to Titan and helper outcomes are Titan's until it records them processed with `othrys titan processed <record-id>...`. A completed turn or a `NO_REPLY` clears nothing. Each ordinary Titan turn lists them with their record ID and sender, including after a restart: those no completed turn has shown come first, worker reports are cut to 400 characters and helper outcomes to 600, the list stops near 3,000 characters and counts the rest. The command refuses an ID no turn has listed and clears exactly the IDs it names. Processing is Titan's own statement that it dealt with the update; Othrys does not check what it did. A helper batch that fails leaves its reports with Titan the same way.

Each helper batch carries, for every task it grants, the entries saved since the helper's last outcome on that task, oldest first: at most 20, each cut to 220 characters, without the turn activity that the task's `state.md` already shows. The helper reads `state.md` for the task's current state and goes to the logs only for older history. The helper can read the Titan and task records and transcripts in its grant. It can read a whole file or a line range, use `tail -n` for the last lines or `tail -n +<N>` to start at line N, and use `grep` to search one granted file at a time. The helper instructions exclude recursive search, pipes and output redirection. A Claude helper session runs without the hooks in Claude settings files, keeping the instructed command forms unchanged.

Each routine helper turn has a 10-minute time limit by default. Set `titans.<id>.helperTurnMinutes` in `settings.json` to a whole number of minutes from 1 to 35,791 to change it for that Titan. Changes apply to the next turn, including a resumed conversation. A helper batch that fails, reaches its time limit or returns unreadable output goes back to Titan. After two consecutive agent failures, Othrys sends all work to Titan for 5 minutes. Once the pause ends, the helper tries one batch. Each failed try doubles the pause up to an hour, and a successful batch clears it. Interruptions such as an Othrys restart preserve the failure count. `othrys debug health` shows the pause under `helper.cooldown`, and the log records a `helper.cooldown` warning when the pause starts or extends.

## Isolated checks

Use a temporary `OTHRYS_HOME` for trials. When portless is installed, use `OTHRYS_HOME=<temporary-dir> portless <unique-name>.othrys othrys serve` and the URL it prints. Otherwise use `--port 0`. Setup changes hooks, skills or the login service beyond the selected home; use `--preview` to inspect those targets. On server startup after an upgrade, Othrys replaces its own old global CLI skill links with `othrys-use-cli`, preserving custom skills. Titan refreshes its shipped skills before each turn and removes the old settings skill name.

## Stop and resume

Stop everything in Titan's header, or in the top bar on a phone, pauses Titan and its workers immediately, including the processes Othrys manages for them. It and its Resume ask first, naming how many workers stop or start again; the dialog closes if Titan's state or the connection changes while it is open. Enter confirms and Esc cancels. Stop in Titan's message box ends only Titan's running turn, its compaction or a running upgrade: workers and their jobs keep going and nothing is paused. Project and card controls pause only their own scopes. A project pause applies to every Titan using that project. A grouped column's header changes every project in that column: it shows Resume when all are paused, otherwise Pause stops the remaining projects and its tooltip names those already paused. The scopes remain independent: resuming a card cannot override its project or Titan, and resuming Titan leaves a separately paused project or card paused. Pauses survive server restarts and upgrades. Existing discussion holds become card pauses when the home is opened; older hold and release log entries remain readable.

Use `othrys pause --titan <id>`, `othrys pause --project <name>` or `othrys pause --task <id>` and the corresponding `othrys resume` command. An agent must pass the exact owner message with `--ask "<owner words>" --message <owner-message-id>`; the saved pause keeps that attribution. UI actions require no quote. An owner message to stopped Titan resumes its stopped work; an owner message to a paused card resumes that card. Messages remain queued when the card's project or Titan is still paused. Resume restarts the workers whose work was interrupted, with the names of managed jobs stopped with them, and reports to Titan.

The current pause is saved in the task's `task.json`, `projects/<folder>/project.json` or the Titan's `titan.json`. Project names that map to the same folder share its pause, memory and tasks. The offline pause check locates the task's current folder through the task index, including dated folders, sub-tasks and cards without a project. Logs keep the stop/resume history, including `projects/<folder>/project.log`, and chat keeps the corresponding notices. The server uses one run gate for starts, delivery, recovery, helpers, wakes and alarms.

Account quota waits are independent of owner pauses and apply only to agents using that account. Othrys reads structured provider limit events and saves the turn decision in the home’s small `accounts.json`, keyed by account ID. A reported reset resumes queued work automatically, including when it passed while the server was stopped. An owner pause still prevents that work from starting. Existing fresh usage readings can clear the wait early if quota becomes available again; Othrys adds no quota polling loop.

When the provider supplies no reset time, Othrys keeps the work queued without guessing a deadline. A new owner message or Resume permits one attempt. Another structured refusal returns that account to waiting rather than retrying it. Other accounts remain available.

Titan’s chat shows one account-quota notice and directs you to its composer’s agent picker. Switching that picker starts its waiting work on the new account immediately. Messages sent while waiting stay in chat without a quota reply or queued mark. Worker cards show the account’s wait, and Titan receives one item per account listing the waiting cards. The account’s reset clears that item when it is no longer needed.

The Quota warning setting warns once per account and limit window when the remaining share reaches its threshold. The shared slider runs from 0 to 30 percent, defaults to 10 percent, and 0 turns warnings off. Warnings survive restarts and change no worker-start or dispatch choice.

For a cooperative script, run `othrys pause --task <id> --check`. It reads only the small scope files and does not require or start the server. Exit 0 means allowed; exit 3 means paused. Add `--json` for `{ "mayRun": false, "reason": "…" }`. A missing scope file means that scope is not paused. The check requires a task ID, not a card title or key; `--project <name> --check` and `--titan <id> --check` check those scopes directly. The check changes no pause and needs no owner quote.

A script should check before starting a queued command and while its command runs, leave its queue or stop only its own command process group when paused, release its resources, and report what stopped through its normal completion channel. The completion message waits with the task's other inputs. The owner's machine-local heavy-run helper follows this contract, using a separate process group and SIGTERM followed by SIGKILL after a grace period; it treats a missing older check command as not paused. Othrys does not ship that helper, inspect its jobs or stop other tmux sessions.
