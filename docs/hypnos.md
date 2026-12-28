# Hypnos

Hypnos saves one night for a workspace. Its rules apply to Titan and worker inputs during that night. It preserves ongoing work and uses the existing Titan wake queue to announce a start, instruction change or end. A busy or paused Titan hears the notice when its ordinary queue permits it; saving a notice does not mean the agent received it.

## Tonight

The moon in Othrys navigation controls Hypnos for the selected Titan’s workspace. With saved rules and a previous wake time, it starts the next night immediately. Otherwise Tonight opens for the missing rules or wake moment. During an active night the moon opens Tonight to inspect or edit it. Other Titans of the same workspace receive mode changes through the existing home connection.

Tonight edits the same Markdown rules file as agents and the owner. External edits appear through the existing memory watcher, while a conflicting draft stays available to choose explicitly. An active night keeps its rules snapshot until Use tonight. Tonight only changes the current override; it is empty for a new night. The wake field follows the browser’s 12- or 24-hour clock. Type `730`, `7:30` or `07:30` for the same morning time; AM/PM is accepted too. It picks the next occurrence in the computer’s visible timezone, with today or tomorrow beside it. Longer nights can be requested in chat or through an explicit CLI timestamp. Invalid times are refused. Good morning ends Hypnos while running workers continue.

Before starting, the button says Good night; during a night it says Good morning. Every night edits the saved rules, while Tonight only applies once. Protection and notification rows show the current recorded facts. On-battery information comes from the computer’s existing vitals reading; an unavailable reading supplies no battery claim. Battery power never prevents a start. An unconfirmed change remains visible as Checking while the shared connection retries the original action ID. Check again reads the saved state; it creates no second resend queue. Each edit targets the saved night it began against, so an interrupted request cannot change a replacement night.

## Morning catch-up

After a night ends, the moon becomes a sun with an unread dot until its catch-up has been opened. Press it to read Needs you, Decisions, Done and Open. The first nonempty tab opens initially; later changes keep the owner’s selected tab. Opening is saved with the night and shared across devices; afterwards the moon starts the next night as usual. Good morning opens this same window immediately. While an end is still being checked, the window says Waking and waits for the completed range before acknowledging it.

Every workspace Titan has Good night and Good morning chat milestones. Press a Good morning milestone to reopen that exact saved night, including older nights. The heading shows the current name of that night’s own workspace, even after the Titan moves to another; it says Workspace unavailable when no configured workspace matches. There is no separate night list. The shared app search stays in the window; saved reports, task changes and identity edits update it through the existing native connection. A failed read has an explicit retry. Decisions lead with the decision, reason and owner effect, with recorded alternatives visible. Recorded instructions remain behind Rule. A missing wrap-up stays explicitly missing. Full log shows the saved lifecycle and reports, with native task facts and links to their conversations; observation gaps remain gaps.

Comment on an item opens its existing task or Titan conversation with the night and item quoted into the shared draft. An item that needs you quotes its question. The previous draft is retained. Write to, followed by the Titan’s name, quotes the whole night into the selected Titan’s conversation. Sending, queueing, refusal and retry remain the ordinary chat behavior.

`othrys hypnos --catch-up --night <id>` reads without marking opened. Add `--opened` only after showing an ended night to the owner, with a stable `--event-id` for a retry. The receipt is stored as `catch-up.json` beside that night. It does not change `night.log`, `records.log`, settings or Titan event formats, and older servers ignore it. A read does not imply that the owner opened the window.

Ordinary observation ticks keep the closed page quiet. Lifecycle, protection, notification hold and new gap changes still publish. Tonight reads the current computer clock when it opens and advances that clock locally while the window stays open.

## Save rules and start

`othrys hypnos` shows the current Titan's workspace, its rules file, active night, previous night and the previous night's wake time in its recorded computer timezone. `--json` returns the same fields for a script, including current `keepAwake`, `notificationHold`, `gaps`, `observationCoverage` and `lastObservedAt` facts.

```sh
othrys hypnos --rules 'Continue approved work. Leave archive decisions for morning.'
othrys hypnos --start --wake-at 2030-12-28T07:30:00-03:00 --note 'Finish the guide first.' --event-id night-start
othrys hypnos --end --event-id night-end
```

Use an ISO date and time with an explicit timezone for `--wake-at`, or `--wake-time HH:mm` for the next occurrence on the computer’s clock. `--wake-local YYYY-MM-DDTHH:mm` selects an explicit computer-local date and time. With local values, `--wake-zone <IANA-zone>` refuses if that timezone changed after it was read. `--expected-night <id>` refuses a first delivery against a different latest night; `none` expects no saved night. An already-recorded action ID still returns its earlier outcome. Use `--wake-at` alone to edit an active night, or with `--start` when starting one. Start uses the saved rules immediately and requires a future wake moment and nonempty rules. The first start wins when Titans in the same workspace race; another start returns that night. The first end ends it. Reusing a night action ID never creates or ends a later night, including a request coalesced with an earlier start or end.

The plain Markdown rules live at `memory/poleis/<workspace>.hypnos.md`, beside the workspace memory. Edit that file directly or replace it with `--rules`. This is a file edit; `--event-id` is refused with `--rules`. Rules are excluded from ordinary memory. An active night keeps its saved snapshot until `othrys hypnos --apply-rules` explicitly applies the edited file as a new instruction version. `othrys hypnos --wake-at <ISO-with-timezone>` changes a running night’s wake moment as a new instruction version, announces it through the same queue and replaces the timer. A past moment is refused; it never means end. Retrying its action ID does not change the night again.

`othrys hypnos --note '<text>'` replaces only this night's note; an empty note clears it. A note takes precedence over the saved rules for this night and grants no additional authority.

Titans and workers receive the active instructions separately from the ordinary memory budget on their next input. A conversation that received the night context gets an explicit removal when leaving it. Fresh conversations receive no inactive-night text. Changing a file alone does not interrupt a turn or silently rewrite the active snapshot.

## Saved nights and recovery

The home has one Hypnos service. Each night has a flat folder `hypnos/<YYYY-MM-DD>-<HHMM>--<uuid>/` containing an authoritative append-only `night.log` and a replaceable `night.json`. The workspace UUID is kept in `memory/poleis/<workspace>.hypnos-id.md`, excluded from ordinary memory and moved with the rules by a workspace rename. Night folders stay where they are. Nothing is added to `settings.json`.

The journal records starts, instruction snapshots, wake-time changes, ends, coalesced requests and receipts that a Titan notice entered the existing durable queue. The computer timezone and wake moment are captured at start. An ordered field keeps sequential nights in order even if their clock times match or move backwards. A complete journal rebuilds its projection only when the projection is absent or different. Projection errors are logged without discarding the authoritative night. An incomplete final journal line is preserved in `night.torn` before the next append.

Only a possible latest damaged night makes its workspace unavailable. Damage older than a readable later night in that workspace, or with a folder date more than two days back, is reported once and otherwise ignored. Known journal order takes precedence over folder timestamps; unknown order uses a conservative minute comparison. An unidentified possible-current log is treated as uncertain until an explicit start or end.

An explicit valid `--start` or `--end` sets aside those possible-current damaged folders unchanged under `hypnos/set-aside/`, reports their destinations in the command’s notices and continues. Invalid start or wake inputs are refused before moving anything. `hypnos/recovery.log` keeps once-report and recovery-end action receipts so a retried recovery end cannot end a later night. There is no need to repair JSON to start a new night or explicitly wake the workspace.

A restart ends any night whose wake moment has passed. The previous server ignores these feature-owned files and can still serve ordinary commands; returning to this version reads the saved night again. No new event type is written to Titan or task logs: notices use their existing `titan.wakes-observed` queue.

## Keeping awake and observation gaps

On a Mac, confirmed active nights share one owned `caffeinate -i -w <server-pid>` child. It prevents idle system sleep, lets the display sleep, and exits when the server process exits. Ending the last active night or stopping the server releases that exact child. No other process is signaled. Battery power does not stop a night; the battery can still run out, and a closed lid or forced sleep can interrupt observations.

`keepAwake.state` reports the current observed result: `starting` while the child is being launched, `active` with the owned PID, `failed` if the child could not start or exited unexpectedly, or `unavailable` on other operating systems. After failure, a later regular server tick retries protection while a night remains active, at most once a minute. Queries do not trigger a retry, and ending the last night cancels it. An inactive workspace says `inactive` even if another workspace has a lease. Failed or unavailable protection leaves the saved night and its work running. Linux protection is not implemented.

The existing server tick observes each confirmed active night. A gap is recorded only after three expected observation intervals have passed without a record; an ordinary minute tick is not a gap. Each night may contain an optional `observations.log` and a replaceable `runtime.json` checkpoint. They add no lifecycle events that the foundation reader would reject. Checkpoints are throttled and a backwards wall-clock change never creates a negative gap. A recorded gap says **No observations**, not that the computer was asleep or no work happened. A missing or damaged checkpoint leaves earlier coverage `unknown`; no gap is invented to fill it.

## Held agent notifications

Starting a night holds explicit agent notices in its whole workspace through the existing notification service. Notices queued before the night are held too. Owner reminders continue during the night. Wake edits update the hold to the saved new moment. End, expiry and restart reconcile the same saved hold without creating another notice or delivery queue. A recovery end with no readable night uses its durable recovery receipt to finish releasing a hold after a restart; retrying it cannot release a newer active night's hold.

The notification service uses the same lasting workspace UUID for holds and stored notices, including notices created before the first night. A workspace rename moves its identity file, so existing and new notices remain under the same hold. Its JSON format is unchanged. If a workspace identity is damaged, a notice or reminder falls back to its current name and logs the damage rather than refusing delivery. `held` or `queued` means saved, never proof that a phone displayed or read it.

## Decisions, results and catch-up

Active night instructions include the saved night ID. Use it on a late report, including after a task moves to another Titan or workspace. `--task` accepts any existing task ID or a key in the selected Titan; it defaults to the worker’s task, or the Titan conversation. Without `--night`, reports use the task’s current workspace’s active night, otherwise its latest saved night.

```sh
othrys hypnos --night <night-id> --decision 'Kept the existing API' --why 'It covers the requested behavior' --effect 'No configuration change' --alternatives 'Separate service: another process to manage' --event-id api-decision
othrys hypnos --night <night-id> --result 'Guide updated' --state done --proof 'https://example.invalid/guide' --event-id guide-result
othrys hypnos --catch-up --night <night-id>
```

A decision records what was decided, why and its effect for the owner. Include alternatives and their trade-offs when available. A result records what is done or its state, with a link or other proof. `--state` accepts `done` or `open` and records the agent’s claim without changing the native task outcome. A missing state is saved as a gap and listed as open unless the task’s native outcome says done. Missing content is saved; the receipt lists gaps instead of discarding the report. Keep summaries concise and public; do not copy private reasoning or transcripts.

The server fills the task, current Titan, time and the saved night instruction version at report time; this is not proof that an agent read that version during its work. Reuse the same `--night` and `--event-id` with identical content for a retry: the original record and provenance are returned. Changed content under that report ID is refused. To correct a report, write a new record with a new ID.

Explicit reports live in the night’s separate `records.log`, serialized with night changes. They add no lifecycle or task event types. Damaged lines leave the night running and remain byte-for-byte in the file. New reports append after them on their own lines, including after a torn final line. Receipts and catch-up name the damage, and retries compare readable records. Only an actual read or write failure refuses a report.

Catch-up reads existing task-times spans and native outcome, link and owner-wait events in the night’s range. It is limited to the night’s workspace Titans and retains the Titan recorded with historical work after a task moves. It shows done, open results, decisions, needs you, still running, and tasks that worked without a result report. Latest open or unspecified results stay in Open unless the native task is done; a cleared native completion can reopen a late result. Every worked or reported task appears in at least one list. An unreported task has no invented summary; its native history and shared task-chat link remain available. Current task status is distinguished from the outcome saved during the night. A saved agent report is a claim, not independent proof that a result succeeded. Automatic work discovery is scoped to the night’s workspace Titans; a task dispatched by another workspace’s Titan enters this catch-up through an explicit report naming the night.

The morning window reads this catch-up; the sky window follows separately.
