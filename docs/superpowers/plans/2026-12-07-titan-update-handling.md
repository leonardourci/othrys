# Titan update handling

**Goal:** A meaningful update stays Titan's until Titan says it processed it, routine helper work is visible without a wake, a heartbeat finds updates nothing delivered, and a request that needs an answer is followed until one arrives.

**Architecture:** Everything extends the existing Titan state and scheduler: `contextNotes` is the one store of updates, the stall check is the one poller, and the steering inbox holds reply expectations. No new store, timer or process.

## Global constraints

- Server and CLI contracts only; no `ui/` redesign and no `shells/` change.
- A completed turn or `NO_REPLY` never clears an update.
- Internal updates keep their sender, task and record ID and are never shown as the owner's words.
- Quiet scans call no model. Hidden, interrupted and outside Titans behave as before.
- Declared waits (4 hours or an earlier `until`), owner-question reminders and PR following do not change.
- No new settings: the heartbeat uses `reviewMinutes`.
- One-time state changes run at server start and keep pending work.

## Design

### Processed updates

An update is a context note with `report: true` that the helper did not settle as routine: a worker's `done`, `needs-you`, `blocked` or `reply` line, a report sent with `othrys send`, a routine-helper outcome that needs Titan (ID `helper-finished:<batch>:<task>`), or an unanswered request. A failed helper batch keeps its reports as updates.

- Every ordinary Titan turn lists unprocessed updates: worker reports cut to 400 characters and helper outcomes to 600, 3,000 in total, oldest first, with a count of what is held back.
- `titan.presented` records which IDs a turn put in front of Titan. `titan.context-delivered` marks them `shown` once that turn completes; it no longer removes them.
- `othrys titan processed <id>...` (Titan or the owner) records `titan.processed`. It refuses an ID no turn presented and clears exactly the IDs named. Repeating it changes nothing. Updates a completed turn has not shown are listed before the ones left unprocessed.
- The helper wake still fires only for helper outcomes no completed turn has shown.

### Routine helper awareness

The helper outcome gains `silent`, true only for a routine outcome where nothing changed and nothing was done. A visible routine outcome becomes a context note shown once on the next turn, newest first within 2,000 characters with an omitted count. It wakes nobody.

### Heartbeat

In the stall check, every `reviewMinutes`, doubling after each beat that finds nothing up to 120 minutes (or `reviewMinutes` when larger), back to the base on any other wake; 0 turns it off. A beat reads only saved state: updates no completed turn has shown, that the helper does not hold and the wake queue does not carry. The helper may take them under its usual grant; otherwise Titan is woken. Nothing is marked shown until a turn completes, so a restart repeats the scan and loses nothing. The schedule itself is in memory.

### Pending replies

`othrys send --task <task> --text <request> --needs-reply` saves the expectation on the inbox instruction before it is sent. The worker answers with `reply: <instruction-id> <answer>` in `worker.log`; only that line on that task resolves it. Delivery and read receipts never do. Without the flag nothing is owed.

The request falls due 120 seconds after the end of the turn that took it, taken from the turn records in the task's `activity.log`, so restarts and later turns keep that time. Othrys then sends one reminder (instruction `chase:<id>`) that asks only for the answer. If the reminder's turn also ends unanswered for 120 seconds, its delivery is exhausted, or the task's assignment changed, Othrys records `task.steering.unanswered` once, which becomes an update for Titan. A held, done or waiting task, an open question or permission request and an interrupted worker are left alone until that clears. Expectations never expire.

## Review focus

- A restart between presentation and processing keeps the update and still accepts its ID.
- Processing an ID never clears an update that arrived after the turn.
- An unprocessed update must not start a wake loop.
- Two requests on one task answered out of order resolve only their own.
- A server restart between recording and sending the reminder sends it once.

## Transition coverage

Pending updates and reply expectations live in Titan and task records, not in an agent's context, so compaction, a model change, inscribe and a restart need no new behaviour. What pins that:

| Boundary | Covered by |
| --- | --- |
| Compaction, model change and restart with a listed update and a newer unlisted one | `tests/updates.test.ts` |
| Routine helper work recorded before a compaction waits for the next ordinary turn | `tests/updates.test.ts` |
| Worker compaction, restarts and later unrelated turns with a request owed: still owed, same due time, one reminder | `tests/replies.test.ts` |
| Ended, interrupted and replaced workers with a request owed | `tests/replies.test.ts` |
| Held and re-held inputs keep their IDs and order through compaction | existing `tests/chat.test.ts` compaction queue tests |
| Inscribe keeps its starting cutoff; `/inscribe-compact` compacts only after a finished pass | existing `tests/inscribe.test.ts` |
| A fresh digest after a native context reset | existing digest tests; pending updates are listed on turns independently of the digest |

A turn that ends in a session already replaced marks nothing processed, because only `othrys titan processed` does.
