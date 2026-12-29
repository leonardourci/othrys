# Hypnos

Hypnos is Away mode for the whole app, at any time of day. When Away is off, the moon opens the selected Titan’s Hypnos preferences. Review the two fixed rules and that Titan’s preferences, then press **Start Hypnos** to turn it on for all Titans. Closing the window leaves Away off. While Away is on, press **I’m back** in the window or on the sky to end it. Messages to a Titan and running tasks continue as usual and leave Away on. When asked in chat, Titan confirms once unless the message already confirms the intent.

The sky follows the computer’s clock. Its sun or moon changes position at most once a minute while the page is visible; hidden pages stop that clock. A small read receipt supplies the computer time, with monotonic elapsed time during a connection gap; the phone’s wall clock is never used. Sunrise and sunset use the representative coordinates from the computer’s time zone in the system’s `zone.tab`, with fixed local 06:00 and 18:00 when unavailable. This uses no personal location. Reduced motion keeps the picture still. Only currently running tasks have named marks. Press one to open its ordinary task view; the moon returns to the sky. Titan navigation and the shared composer use the normal chat and message delivery.

## Commands and preferences

```sh
othrys hypnos --start --event-id away-start
othrys hypnos --end --event-id away-end
othrys hypnos --rules 'Merge when checks pass'
othrys hypnos --json
```

There is no wake time, countdown or expiry. The first concurrent start keeps its period ID and start time. Switch commands acknowledge a durable append to `hypnos/mode.log`. Reuse an action ID when retrying; different on/off content under that ID is refused. An earlier start retry never reopens an ended period. The page sends `--expected-period <id|none>` so a delayed first end cannot stop a replacement period; accepted retries are recognized before that guard. Concurrent starts still coalesce. `--clock` reads the computer’s current clock and timezone without publishing a home change.

Each Titan’s plain preference list lives in `hypnos/<titan>/rules.md`, one rule per line. Open Hypnos preferences from the Titan menu or the Hypnos heading on the sky. Suggested chips are optional: tap to add or remove them, or use + for a custom preference. Enter or a click away saves an edit without starting Hypnos. **Start Hypnos** saves an open edit and checks the saved preferences before starting. If the file changed, or the list changed during a search, review the full list and confirm again. While a preference edit is unconfirmed, that Titan’s window keeps **Start Hypnos** disabled until a read shows the saved text or you reload the page. The list has the app’s normal search. Edit the file directly or with `--rules`; a plain file edit takes no event ID. Every active Titan or worker input reads the entire list for that Titan, separately from ordinary memory. The fixed rules **Never spend real money** and **Never delete real data** come from code and cannot be removed or overridden by the file. Fresh conversations receive no inactive context; one that received active rules gets an explicit removal on its next input after the mode ends.

`--expected-rules '<previous text>'` makes a replacement conditional on the text it was edited against. An identical saved replacement can be retried; a different intervening edit is refused. The window shows edits immediately, keeps queued edits against their original text, and restores a refused draft without replacing a newer one. An unconfirmed write keeps its preview and pauses further edits until a read confirms its saved text. Preferences load when the window opens, rather than travelling in every page update.

## Saving and recovery

`hypnos/mode.log` is the only authority for global on/off, each period’s ID, and its start/end times. There are no per-Titan lifecycle copies or snapshots. Start/end notices enter the existing Titan wake queue with deterministic IDs; restarting can safely queue them again. A Titan with no start notice for a period gets no end notice for it. A busy or paused Titan receives the notice when its normal queue allows it. Saving a notice does not prove the agent received it.

A failed write or sync makes the mode uncertain until the saved journal is read and synced again. Retrying keeps the event and period already written, so live state and restart agree. A damaged mode journal makes the mode uncertain. An explicit start or end durably preserves a byte-for-byte copy before atomically replacing the damaged journal with the chosen state. A failed replacement leaves the old authority and uncertain state intact. Old unreleased timed-night files are ignored and left untouched. Hypnos adds no settings fields or standing agent instructions.

On a Mac, an active period owns one `caffeinate -i -w <server-pid>` child. It prevents idle system sleep, allows the display to sleep and exits with its server. Ending the mode or closing the server releases only that child. Failed protection is retried by a later regular tick, at most once a minute. Unsupported systems report that protection is unavailable and keep the mode running. Battery exhaustion, a closed lid or forced sleep can still interrupt work.

## Reporting decisions and results

```sh
othrys hypnos --decision 'Keep the old export' --why 'The importer relies on it' --effect 'Existing uploads still work' --basis 'Owner message 42' --alternatives 'A new format would need a migration' --event-id export-choice
othrys hypnos --result 'Import checked' --state done --proof 'CI run 82 passed' --task task-id --event-id import-check
```

A report belongs to the addressed Titan. It names the worker’s task by default, otherwise the Titan itself. Use `--task` with a local key or an existing task ID, even after a move. The default period is the active one or the latest ended one. Pass `--period <id>` for a late report or a retry against an older period. Each Titan’s `hypnos/<titan>/<YYYY-MM-DD>-<HHMM>--<period-id>/records.log` appears on its first report. It contains only decisions and results. State whether a decision follows the owner’s instruction with its reference or was the agent’s own choice. A result is `done` or `open`.

Omitted details are saved and listed as gaps. Preferences capture the file at reporting time, without claiming the author read it. A missing file means no preferences and an unreadable one leaves the capture unknown. Reuse the report ID within its Titan and period for an exact retry. A changed report under that ID is refused. A damaged line stays in place and produces a warning. New reports get their own lines even after a torn tail.

## Reading and writing summaries

Choose **Summary** on the sky to see what the selected Titan has done so far. **I’m back** ends Away and opens the summary for the period you just ended. While Away is off, choose **Hypnos summary** from the Titan menu. **Earlier** opens a searchable list of that Titan’s saved summaries.

Comment on a passage or a pinned drawing and send it through the usual composer. The quote and a link to the period go to the normal chat of the Titan that wrote the summary, even if the task has since moved to another Titan. Sending a comment leaves Away mode unchanged.

If the Titan rewrites a summary while you’re commenting on a passage, the original wording stays in place until you leave the comment. Activity keeps updating. Drawing notes stay on the version you marked. Changing an unsent choice on a newer version of the same drawing in that period moves the answer to that version and keeps any words you added. Option+C (Alt+C) switches between Play and Comment for the drawing whose note you’re editing.

```sh
othrys hypnos --summary --json
othrys hypnos --history --json
othrys hypnos --summary --period <id> --json
othrys hypnos --write-summary '<Markdown>' --period <id> --source <cursor> --expected-revision <number> --event-id <stable-id>
```

The ordinary Titan writes one conversational message covering what changed, results and task drawings, choices for the owner, decisions with their basis and alternatives, and work still running. Workers report their own decisions and results. The active context carries the commands and the period ID. Meaningful changes share one pending update in the usual Titan queue. A busy Titan finishes its turn and a paused Titan waits for resume. Turning Away off requests a final summary through that same queue. Opening a summary or history never starts a turn.

A summary read returns the saved `summary` with its author, time, revision, source and pinned drawing versions. Alongside it, `facts`, `reports`, `drawings` and `warnings` describe the evidence available now. `behind` says when the text has yet to catch up. An absent summary is null. An unreadable summary is null with a warning, and a write leaves the damaged file alone. History lists every global period newest first with the selected Titan’s summary metadata, including periods without a write. Before the first period, history is empty.

Task turns, outcomes, merges, owner waits, schedule changes and runs come from their own saved records. Times and Titan identities follow those records through a move. Work already running when Away began is clipped to the period. Subsequent outcomes and drawing versions do not rewrite an ended period. An explicit late report can add evidence and the Titan can save updated wording against it. A missing report stays missing.

The Titan uses the returned top-level `source` and the saved `summary.revision`, or zero for a first save. A stale source or revision refuses the write. Read again and revise against the new evidence with a new ID. An exact retry keeps its original revision even after newer saves. The Markdown and its metadata, including retry digests and the current drawing references, live together in `summary.md` beside `records.log`. The drawings themselves stay on their tasks. Only a small revision change is published to open pages, which load the selected summary on demand.
