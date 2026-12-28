# Hypnos

Hypnos saves one night for a workspace. Its rules apply to Titan and worker inputs during that night. It preserves ongoing work and uses the existing Titan wake queue to announce a start, instruction change or end. A busy or paused Titan hears the notice when its ordinary queue permits it; saving a notice does not mean the agent received it.

## Save rules and start

`othrys hypnos` shows the current Titan's workspace, its rules file, active night, previous night and the previous night's wake time in its recorded computer timezone. `--json` returns the same fields for a script, including current `keepAwake`, `notificationHold`, `gaps`, `observationCoverage` and `lastObservedAt` facts.

```sh
othrys hypnos --rules 'Continue approved work. Leave archive decisions for morning.'
othrys hypnos --start --wake-at 2030-12-28T07:30:00-03:00 --note 'Finish the guide first.' --event-id night-start
othrys hypnos --end --event-id night-end
```

The wake moment needs an ISO date and time with an explicit timezone. Use `--wake-at` alone to edit an active night, or with `--start` when starting one. Start uses the saved rules immediately and requires a future wake moment and nonempty rules. The first start wins when Titans in the same workspace race; another start returns that night. The first end ends it. Reusing a night action ID never creates or ends a later night, including a request coalesced with an earlier start or end.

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

`keepAwake.state` reports the current observed result: `starting` while the child is being launched, `active` with the owned PID, `failed` if the child could not start or exited unexpectedly, or `unavailable` on other operating systems. A failed inhibitor is not automatically retried during the remaining active leases; a restart, or releasing all leases and starting a new night, retries it. An inactive workspace says `inactive` even if another workspace has a lease. Failed or unavailable protection leaves the saved night and its work running. Linux protection is not implemented.

The existing server tick observes each confirmed active night. A gap is recorded only after three expected observation intervals have passed without a record; an ordinary minute tick is not a gap. Each night may contain an optional `observations.log` and a replaceable `runtime.json` checkpoint. They add no lifecycle events that the foundation reader would reject. Checkpoints are throttled and a backwards wall-clock change never creates a negative gap. A recorded gap says **No observations**, not that the computer was asleep or no work happened. A missing or damaged checkpoint leaves earlier coverage `unknown`; no gap is invented to fill it.

## Held agent notifications

Starting a night holds explicit agent notices in its whole workspace through the existing notification service. Notices queued before the night are held too. Owner reminders continue during the night. Wake edits update the hold to the saved new moment. End, expiry and restart reconcile the same saved hold without creating another notice or delivery queue. A recovery end with no readable night uses its durable recovery receipt to finish releasing a hold after a restart; retrying it cannot release a newer active night's hold.

The notification service uses the same lasting workspace UUID for holds and stored notices, including notices created before the first night. A workspace rename moves its identity file, so existing and new notices remain under the same hold. Its JSON format is unchanged. If a workspace identity is damaged, a notice or reminder falls back to its current name and logs the damage rather than refusing delivery. `held` or `queued` means saved, never proof that a phone displayed or read it.

Decision records and the Tonight, morning and sky windows follow separately. This server part has no product UI changes.
