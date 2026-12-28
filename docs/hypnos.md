# Hypnos

Hypnos saves one night for a workspace. Its rules apply to Titan and worker inputs during that night. It preserves ongoing work and uses the existing Titan wake queue to announce a start, instruction change or end. A busy or paused Titan hears the notice when its ordinary queue permits it; saving a notice does not mean the agent received it.

## Save rules and start

`othrys hypnos` shows the current Titan's workspace, its rules file, active night, previous night and the previous night's wake time in its recorded computer timezone. `--json` returns the same fields for a script.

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

This first server part supplies the saved mode and CLI. Keeping the computer awake, observed sleep gaps, notification holding, decision records and the Tonight, morning and sky windows follow separately. Starting this version of Hypnos does not yet keep the computer awake or hold notifications.
