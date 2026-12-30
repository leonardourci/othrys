# Native file store

The daemon keeps canonical state in memory and appends native facts to one Titan log and one log per task. A Postgres-era home is not read; a native `~/.othrys` home is reused as is.

## Files and identity

```text
$OTHRYS_HOME/
├── projects/<project>/        tasks with no project go in projects/ideas, the Ideas row
│   ├── memory.md
│   └── tasks/<task>/
│       ├── task.log
│       ├── activity.log
│       ├── times.jsonl     the task's state changes and long commands (derived)
│       ├── worker.log
│       ├── brief.md
│       ├── owner          the Titan that handles the task
│       ├── state.md
│       ├── outputs/       full tool outputs of the task's chat lines, one file per month
│       ├── drawings/<name>/   the versions of a drawing shown on the task, one page each
│       ├── task.json      the card: title, goal, status, outcome, links, tags (derived)
│       └── subtasks/<task>/   a sub-task's folder, same files
├── ran/<UTC day>.jsonl      what ran that day, one line for each turn (derived)
└── titans/<titan>/
    ├── titan.log
    ├── activity.log
    ├── times.jsonl
    ├── state.json, runtime.json   the Titan's saved state (derived)
    ├── memory.md
    └── ideas/<task>/      older tasks with no project, same files
```

A new task's folder is named `<YYYY-MM-DD>-<HHMM>--<uuid>` (UTC creation time and the uuid of its `task-<uuid>` id, set once and never renamed); folders of older tasks, and of tasks whose id is not `task-<uuid>`, are named by the task id, and the store reads both. A sub-task created under a parent lives in the parent's `subtasks/` folder: it moves with its parent when the parent changes project and stays there when its own project changes.

`task.json` holds what the card shows: `v`, `id`, `title`, `goal`, `project`, `titan`, `parent`, `rank`, `status` (`working` while an agent works, `needs-you`, `blocked`, `done`, or `waiting` for every other state after a worker started; null before a worker starts, unless the task is queued, held or waiting, which reads `waiting`), `outcome`, `hidden`, `dispatch`, `copy`, `links`, `tags`, `log` (the file that holds the task's history) and `createdAt`. Othrys writes it beside `state.md`, through a temp file and a rename, only when one of those fields changes: opening the home leaves a current file untouched and writes a missing one again from the logs. A change to `title` or `tags` made by hand while the server runs is applied to the card as an edit by `file` within about a second of the Titan's next state change, or within about a minute when the Titan is idle; a hand change to any other field is written over with the derived value, and so is an edit made while the server is stopped. Othrys refuses a file that is not a JSON object, names another task's `id`, has an unknown `status` word, has a `title` or `tags` of the wrong type, or has an empty title or tag: it leaves that file as written, logs the problem once and keeps the card's last good values. Status lines go to `worker.log`, by hand or with `othrys task status`; Othrys does not read status lines appended to `task.log`.

`activity.log` uses the same line format as the other logs and holds the scope's turn records. The store does not fold it: the daemon reads it at open to place its records in the event sequence and to set each session's turn fields, and appends to it after the commit's decisions. A torn final line is truncated like any log tail; a file that cannot be read is reported and left alone, and Othrys stops appending to it.

A state line has `t: "state"` and records one change of a card's state: `at`, `by` (who caused it), `from`, `to` and `why`. The writer queues it for `task.log`, or for `titan.log` for the Titan's own turns, right after the save that changed the card; nothing waits for it, and a line that a crash loses is written at the next change. It carries no `event`, and its `change` keeps the newest state and its time as `status` in the scope's saved state; the next change is compared with that, so a restart repeats nothing. Its `v` is 2, so a build from before these lines skips them. A state line is not among the accepted ids and takes no place in the sequence of records: the numbers other records get at a restart stay the same. An agent that Othrys runs stops with the server, so the next start closes a turn it cut at the last write to the agent's transcript, and the line's `at` is then older than the lines around it.

`times.jsonl` is a small copy for reading times without opening a log. Each line has `v` and is either a state (`at`, `state`, `why`, `by`) or a command that took 10 seconds or more (`id`, `from`, `to`, `tool`, `what`). Othrys appends a state after the log is saved, and a command just before it saves the task's chat lines, so a stop in between can repeat a command, which a read ignores, but never lose one. It never rewrites the file for a change. When an append fails, it removes the file. A rebuild waits its turn with the chat lines saved to the same log. A read goes back from the end of the file only as far as the time asked for. A file that is missing, damaged or of another version, or whose last state differs from the saved `status`, is built again from the logs. States read from turn records and outcomes, for the time before a task's first state line, are marked `derived`. A Titan's file holds no commands.

`ran/<UTC day>.jsonl` answers what ran in a span without going through the tasks. Each line has `v`, `titan`, `task` (`$titan` for the Titan's own turns), `from` and `to`. Othrys appends a turn when it ends, whole and to each day it touches, just before its line in `times.jsonl`; turns that still run come from memory. `ran/filled` says that the days before were filled in from every `times.jsonl`. That happens once, after a start is over, in small steps with pauses that a waiting question leaves out. When it stops in the middle, the next start begins again and adds nothing twice. Every later start reads only the tasks that changed since a day before the newest file, which finds a turn that a crash or an older build left out. When a line cannot be written, for example on a full disk, Othrys logs it and removes `ran/filled`, so the next start fills everything again. The titles are never in it. Deleting the folder loses nothing: the next start fills it again.

Each log line is newline-terminated JSON. Its header is `n`, `v`, `at`, `by`, `t`, `id`, followed by the fact's fields. `v` is the log format version, 1 today and 2 on a state line; a line without it reads as version 0, and a line with a higher `v` than this build knows keeps its number but is not applied. A chat line, one of the task's messages and tool notes, has `t: "chat"` and its header in the order `n`, `v`, `t`, `id`, `at`, `by`, so replay recognises it from its first bytes, counts it and skips it without parsing; it takes a line number beside the decisions, is never folded into the task's state and is not recorded among the accepted ids, so repeating its id appends it again. Othrys appends a task's chat lines when its worker's turn ends, from the task's session transcripts and the Titan messages about the task, skipping ids already in `task.log`. A message to the worker names who wrote it and holds only their words: `kind` is `owner` for the owner, `agent` with a `sender` such as `titan` or `worker:<task>` for Titan and other agents, `owner` with the agent's name as `sender` for a local agent, and `milestone` with the `sender` `othrys` for Othrys itself. An `agent` line without a `sender` is the worker's own. Lines saved before 2026-12-31 can show such a message as `owner`, with the text Othrys wrapped around it. A tool note's `full` names `<YYYY-MM>.log@<offset>+<length>` in the task's `outputs/`. Numbers belong to each log, starting at one. There is no cross-file append counter. Application facts can include an `event` containing the domain decision without its process-local sequence, a `change` containing projection updates, and a `receipt` containing an explicit command result. Sequence references in those values name a scope and native ID. The caller supplies the native ID, including the client or harness input ID for an owner message; the store keeps it unchanged.

Reference conversion applies to application sequence fields and history boundaries. Opaque tool inputs retain literal fields named `native` or `seq`. Compaction and current inscribe cutoffs use their durable decisions as anchors when the preceding live observation has no log entry.

The first Titan fact is `config` and the first task fact is `created`. The task's `owner` file identifies its Titan even if saved state lists a previous owner. If the file is missing, Othrys reads `titanId` from the created event. The application creates task UUIDs. The store refuses a second task with the same ID anywhere in its open home.

At startup, Othrys saves [a copy of a format 1 home](data.md#going-back-to-othrys-050), then copies its tasks and memory to the folders above. It checks the copied logs and their Titan assignments before writing format 2 to `home-format.json`. A task whose log was damaged before moves too and is marked like any damaged task; a damaged Titan log stops the start and leaves the home as it was, because that Titan would not open. To run the migration manually, stop the server and run `pnpm migrate-projects-as-folders` with the intended `OTHRYS_HOME`. The originals remain until you run `pnpm migrate-projects-as-folders cleanup`. Cleanup checks the copies against the migration manifest and refuses if their contents or locations have changed or a task's log is damaged.

Only the daemon opens the store for writing or recovery. Workers read files and append to their own `worker.log`; they must not use the daemon's log repair functions. The host owns the single daemon instance. The store does not acquire filesystem or database locks.

Within a process, opening the same canonical home twice refuses with `STORE_OPEN`, including through a symlink alias. `close()` releases that ownership after draining its queue. The daemon’s server claim enforces a single process.

## Store interface

`openFileStore` takes a home and two synchronous pure reducers, `reduceTitan` and `reduceTask`. The home's parent must already exist; the store creates and durably publishes the home directory if needed. A reducer receives the scope's previous state, its ID and a numbered native fact. It validates that fact and returns plain JSON state. It performs no I/O, clock reads or random choices.

| Operation | Result |
|---|---|
| `createTitan({titan, facts})` | Publishes a Titan folder with its first facts. |
| `createTask({titan, task, facts})` | Publishes a task in its project's folder, or in the Ideas folder `projects/ideas/tasks/` when it has no project. |
| `changeTitan({titan, decide})` | Decides and appends Titan facts in queue order. |
| `changeTask({titan, task, decide})` | Decides and appends task facts in queue order. |
| `change({decide})` | Reads the durable queue prefix and validates every changed scope before appending a command’s facts. |
| `moveTask({from, to, task, id, at, by})` | Records the move and updates the task's `owner` file in place. |
| `titans()` | Lists the native Titans loaded in memory. |
| `read({titan})` | Returns a copy of its state, task states, worker cursors and scope errors. |
| `locateTask({task})` | Resolves the task's current Titan and folder. |
| `close()` | Stops accepting commands, and finishes the earlier writes. |

A decision receives its scope's state and a `read({titan})` function for the staged home. It sees the preceding accepted decisions, including ones waiting in the same disk batch. A refused decision discards its draft without discarding adjacent valid commands.

Local setup reads replay native files without opening the writer, repairing tails or completing pending moves.

The application writes the state files after each change and calls `close()` on clean stop. It rebuilds observations from native harness files. Runtime observation handling, socket transport, worker-file following, copy creation and Oracle indexing sit above this interface.

## Receipts and failures

One ordered queue collects commands for up to five milliseconds. The store appends each touched file once and calls `fdatasync` before resolving any receipt from the batch. A decision that reads another scope first commits pending writes, so a dependent fact cannot survive without the fact it read. A command that changes several scopes reads the durable prefix and validates all its scopes before any of its facts are appended. This starts a new batch when needed. A receipt contains the original native ID, its file's line number and its accepted timestamp.

Repeating an accepted ID with the same contents returns its original receipt with `duplicate: true`. A different timestamp is a retry of the same intent. Changing the contents or author role refuses with `IDEMPOTENCY_CONFLICT`. Accepted IDs follow a task when its folder moves and survive a restart.

The retained internal batch operation keeps its completed command receipt in the originating Titan log, including when the command changes nothing. That receipt stays with the Titan when a touched task moves. General multi-scope decisions still have the partial-write limits below.

An append or sync failure returns `WRITE_FAILED`, with no success receipt. Some complete lines may already be present. The store reloads and syncs those lines before accepting more commands; retrying their native IDs reconciles the uncertain write without duplicating it. If recovery also fails, further commands return `STORE_UNAVAILABLE` until the home can be reopened.

A failed `change()` may have persisted some scopes before another scope failed. Rerunning `decide` reads the recovered state and can choose different facts. Retry the original scope changes and facts with their native IDs, or independently verify completion in every scope before treating that command as complete.

A move to another Titan first syncs a `moved` fact in the task log, then updates `owner`. Recovery validates the task's replay before completing an interrupted ownership change. Retrying an older move returns its original receipt even if a later move changed the holder. General decisions cannot append move facts. Worker copies stay outside Titan folders and keep their recorded paths.

Changing the project moves the folder to the new project. Clearing the project moves it to the Ideas folder, `projects/ideas/tasks/`. The old folder retains a `moved` marker and a hard link to `worker.log` so workers can keep reporting through the old path.

A worker handoff retains its checkout intent until both task logs and the checkout agree. If a crash records the handoff in only one task log, startup completes the other projection using the same decision ID. Changed checkout contents keep both tasks fenced until recovery can verify the recorded branch and commit.

## Saved state and recovery

Each task's and Titan's folder holds its saved state: `state.json`, `accepted.jsonl` with the accepted native IDs, one file for each long history, and `runtime.json` with the byte and line position covered in the log, the worker byte cursor and a checksum over all of it. Othrys writes them after every change. The checksum is checked before the positions are used for reads or repairs. When it does not match, as after a kill between two of the files, or a file is missing, malformed or from another cache version, that log is read from its first line; without the Titan's own saved state, all its tasks' logs are. Otherwise only the lines after the covered position are replayed. A start deletes the `snapshot.json` that earlier versions wrote, so that going back to one of them never finds an outdated file.

Worker facts carry `off`, the byte immediately after the consumed worker line, `gen`, which counts the different files read as that worker.log, and `tail`, a hash of the bytes just before `off`. A worker line's record id is `worker:<task>:<gen>:<off>`, so the same line keeps one id. A `needs-you` line marks the card for the owner and wakes Titan once; the worker's next line or the next message to it clears it. A new worker fact advances the cursor within the same file identity, the file's inode. A file under another inode or device whose bytes before `off` hash to `tail` is the same history, moved or copied: reading continues at `off` and a `worker-log` fact saves the new identity. Any other file, and the same file with other bytes before `off`, was rewritten: it starts the next generation from its first byte. Only lines whose text the task has not recorded yet become new facts and reach Titan. When the last line is a recorded one, a `worker-log` fact carries it, so the card shows it and nobody is told. The server logs `worker-log.rewritten` with the number of new lines. A same-offset truncation warning is retained; a retry uses the same native ID. The cursor is rebuilt from native facts if the saved state is absent.

Opening a log flushes its folder to disk first, so that a log whose creation was cut off cannot vanish after the daemon answered from it. Only a log that its saved position covers to the last byte is opened without it: the position is saved after the log and its folder reached the disk.

The daemon truncates an unterminated final line or invalid JSON at the end of a log. Corruption before the tail in bytes that replay reads reports the file and byte position as `LOG_CORRUPT`. Bytes covered by valid saved state are not reread on open, so corruption in them is not reported then. A permission-denied canonical log reports `LOG_UNREADABLE`. The affected task remains visible with an error and refuses changes; other healthy tasks continue. A corrupt Titan log refuses changes to that Titan. Legacy folders without `titan.log` are left untouched.

Task cards keep owner text and briefs, worker.log lines, links, unanswered messages, holds, dependencies and outcomes. Running and idle are native session facts. Hidden lifecycle columns, placement rules and task declarations are absent. Native task transcript summaries are not copied into task notes; Inscribe and compaction milestones retain their durable recovery records.

On startup, Othrys replays 0.4.1 logs and turns open owner questions, pending permission requests and outstanding reply requests into ordinary task messages for the owner. Migrated questions keep their authors, wording, context and choices. The original logs and home format stay intact.
