# Data, privacy and uninstall

[Back to Othrys](../README.md)

## Where data lives

Task copies are allocated under `<data-home>/copies/`, shared by every Titan. A task with neither a project nor an assigned folder starts in `<data-home>/runtime/tasks/<task>/scratch/`. Copy reuse checks task and session ownership across the home, so a Titan cannot reuse another Titan’s attached checkout. Existing recorded copy paths stay where they are.

Native workers keep their runtime files in `<data-home>/runtime/tasks/<task-id>/`: `worker.log` is the worker’s append-only report, and `children.json` records its process groups for restart recovery and cleanup. Moving a task to another Titan preserves its native session, pending permission, compaction inputs and runtime folder. The worker’s captured Titan environment resolves to its current Titan when it calls the CLI. Removing the source Titan leaves the moved worker running; closing it or removing the destination stops its tools. Tasks can move during compaction and while messages are held. A worker that is still starting must finish startup before moving.

Worker reports are folded in batches of at most 64 KiB and 128 lines, with the cursor committed after each batch. Catch-up continues without another append. A line longer than 16 KiB produces a visible warning and is discarded through its next newline; the discard cursor survives restart, and the following valid line is processed normally.

Each Titan saves authored decisions and owner words in `titans/<titan>/titan.log`. Each task owns `titans/<titan>/tasks/<task>/task.log`, `worker.log` and derived `brief.md`. Task folders determine membership: moving a task renames its folder, retaining the complete task log. Stable hard links under `runtime/tasks/<task>/` keep the worker’s captured report and read paths working across that move. Copies remain under `copies/`.

Only the daemon writes canonical state. It applies commands through one ordered queue, appends their meaningful facts and syncs the files before returning success. Native IDs make uncertain receipts safe to retry. Each file has its own line number; browser cursors use an in-memory epoch and sequence. Five-minute snapshots, written only after changes, and clean-stop snapshots cache state and byte positions for restart. A snapshot is disposable: the logs remain authoritative. See [file recovery and receipts](file-store.md).

Hook activity, transcript metadata, delivery and the start of a routine helper batch update memory without adding history facts. A finished helper batch and Titan's acknowledgement of its outcomes are saved, so outcomes Titan has not acknowledged survive a restart. Each finished batch records its outcomes or error and any token usage reported by the provider. When the provider reports cost, the batch records the turn's cost and the helper conversation's running cost in US dollars. The `helper.batch` diagnostic also includes the reported turn cost. A turn starting, resuming or ending in a session that belongs to a task or the Titan is saved as an `activity` fact naming the session, harness, model and account, with the transcript position seen then. A session first seen outside Othrys saves its source binding (provider, session ID and transcript path) when that binding is learned or changes, once it belongs to a task; the consumed hook spool is its only source for those pointers. Restart reads each transcript only from its session's last saved position; sessions that belong to no task and no Titan are neither saved nor read. Worker reports retain the consumed file identity and byte cursor, so truncation is visible and replacement reports start from their own cursor.

Othrys saves the result of a project refresh in the task log after a pull request merges. A saved result prevents the refresh from running again after restart. Older merges without a saved result can refresh once after upgrading. Refresh results for done or cancelled tasks and skipped refreshes of the running Othrys install stay in task history without waking Titan.

Every setting lives in one file, `settings.json` in the home: `global` holds the settings every Titan shares, `titans.<id>` each Titan's name, icon, polis, start command, routine helper and recheck interval, `dispatch` and `accounts` the heads dispatch rules and login accounts, and `projects.<name>` each project's folder, the Titans whose boards show it, its landing and merge rule and its copy and start commands. A project no Titan lists stays in the file with its settings. The page and the commands write the same file, and the owner and agents may edit it directly: Othrys watches it, checks each edit and applies it at once, or keeps the last valid settings in use and reports the problem in `settings show` and `setup check` until the file is fixed. While the file holds an edit it cannot apply, other setting changes are refused so the edit is not lost. Each applied change adds one line to `settings-changes.jsonl` with its time, actor (`file` for a hand edit), key, before and after; that file is for reading what changed and is never read back. Board layout, such as project groups, column widths and folds, stays in each Titan's log. Memory is Markdown under `memory/`: `owner.md`, `poleis/<polis>.md`, `titans/<titan>.md`, `projects/<name>.md` and `archive.md`, named one line per file in Titan's context when its session starts or compacts, for Titan to read with its own file tools, named again when one changes after that, and a project's file read into its workers' start prompts; agents and the owner edit them directly. The home also contains hooks, its local authentication token, `server.json`, the daemon’s `server.lock`, diagnostic files and provider model catalogs. Each Titan keeps a derived `oracle.db`, transcript cursors, process records, handoffs, its hosted agent folder, `digest-checkpoints.json`, what each recent context digest showed so the next one lists only changes, keyed by the short id in the digest's opening tag (a missing file starts a full digest), and `startup-growth.json`, the file sizes its startup growth check last saw: daily and when a Titan session starts, the server tells Titan when a memory file it starts with grew 250 estimated tokens (bytes / 3), an instruction file in its agent folder grew 2048 bytes, or its memory files total more than 7500 estimated tokens. `othrys titan inscribe start` and `finish` print the same startup memory total, budget and per-file estimate, so an inscribe pass can bring the files back under the budget and report the result. Oracle is a disposable index over saved task decisions and notes; it does not own state. Nothing at runtime writes inside the repository.

Each Titan keeps the 20 most recent digest checkpoints across its own session and the routine helper's session. A missing or unreadable checkpoint falls back to a full digest. When a memory file leaves a session's context, the next digest names the file that was removed. A full digest, at a session's start or after it compacts, leaves out cards no worker has started: the open-card totals count them, and one is listed once it changes. Only a newly opened session gets the saved conversation summary; a session that compacted keeps its harness's own summary.

Moving from a Postgres build needs a fresh empty `OTHRYS_HOME`: this release does not import old Postgres databases or legacy event files, and it does not delete existing data. A native `~/.othrys` home is reused as is; copy the folder when you want a backup before changing versions. Older builds cannot read native task logs.

A server starting on a home from before `settings.json` moves its settings in once: it builds the file from `settings/events.jsonl`, `config/dispatch-changes.jsonl` (or the two `config/` files before it), each Titan's saved name, icon and projects and the old shared helper and recheck interval, which every Titan keeps. It checks the result, writes it, then deletes `settings/`, `config/` and, once memory lives under `memory/`, the old `projects/<hash>/` memory logs. If the old files cannot become a valid `settings.json`, the server refuses to start, names the problem and leaves them unchanged.

To move memory from a native home that used memory logs, stop the Othrys server and run `pnpm migrate-memory-files` from the Othrys checkout with the same `OTHRYS_HOME`. The migration backs up the old logs, leaves them on disk and skips Markdown files that already exist. Run it before editing the migrated files in Memory.

Agent conversations are read from each agent’s native transcripts. If a harness deletes those files, its side of the conversation goes with them; Othrys keeps the owner’s saved messages, decisions and worker reports.

Remove a Titan through the UI so its task copies and running work are settled before removal.

## Privacy

Othrys stores task history, messages, attachments, project paths, saved memory and its diagnostic logs on your machine. Treat the Othrys data folder and backups as private: transcript redaction does not make every message or attachment safe to publish. The local write token protects server writes; keep it private too.

Agents use the harness and provider you configure, so their prompts and tool results follow that provider's data policy. The GitHub integration contacts GitHub through `gh-axi`. Account configuration stores login folder paths rather than provider tokens.

## Uninstall

Select the installation's home before removing its login service or hooks. For a custom home, export its `OTHRYS_HOME` and add `--allow-custom-home` to the setup commands. Stop the server and settle any task copies before deleting the selected home. The default home is `~/.othrys` and may hold your previous installation. When `~/.othrys` links to `~/.othrys`, delete `~/.othrys` as well; removing the link alone keeps the data.

```sh
othrys setup --remove  # if the login service was installed
# Stop a foreground server with Ctrl+C.
othrys setup hooks --remove
othrys setup skills --remove
pnpm remove -g othrys
```
