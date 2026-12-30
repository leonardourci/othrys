---
name: othrys-schedule
description: Put anything meant for a later time into an Othrys schedule. Read when the owner or your work says tonight, tomorrow, later, at nine, every day, every Monday, remind me, or once the account resets, and before using a timer, wake-up, cron or routine of your own harness.
user-invocable: false
metadata:
  internal: true
---

# Schedule work for later

Othrys keeps the time, also while no agent runs, the computer sleeps or Othrys restarts. Never use your harness's own timers, wake-ups, cron jobs or routines, or a note to yourself, for something at a later time.

1. Choose what happens then:
   - New work: a worker, `{ "kind": "worker", "instructions": "...", "project": "<name>", "level": "simple|medium|hard" }`. Write instructions that stand on their own; nobody remembers this conversation. Selecting premium, changing its worker action or timing, or switching it on requires `--ask "<exact owner words>" --message <owner-message-id>`, checked against a saved owner message; this also applies to an explicit premium model in `agent`. Title edits, switching off, moving an unchanged schedule and deletion need no quote; the saved schedule runs without another one.
   - Existing work goes on, or somebody has to look or decide: a message to the Titan, `{ "kind": "reminder", "text": "..." }`. Name the task and what to do. To reach the owner's phone then, ask in the message for `othrys notify`.
2. Look at `othrys schedule` first: change an entry that already does this instead of adding a second one.
3. Choose when. Times are the computer's:
   - `{ "kind": "once", "at": "2027-01-04T09:00:00-03:00" }`
   - `{ "kind": "every-days", "firstDate": "2027-01-04", "time": "09:00", "days": 3 }`, anchored to the first date, at the same local time
   - `{ "kind": "daily", "firstDate": "2027-01-04", "time": "09:00" }`
   - `{ "kind": "weekdays", "firstDate": "2027-01-04", "time": "09:00", "days": [1, 2, 3, 4, 5], "also": [{ "days": [6], "time": "11:00" }] }`, Sunday is 0
   - `{ "kind": "interval", "firstAt": "2027-01-04T09:00:00-03:00", "hours": 6 }`, 1 to 23 hours
4. Save it under a new UUID, and reuse that UUID when you retry: `othrys schedule --id <uuid> --save '{ "title": "...", "enabled": true, "when": { ... }, "action": { ... } }'`. The answer names the next run; tell whoever asked.

Change one with `--id <uuid> --change '{ "when": { ... } }'`, naming only what changes; `--enabled off` pauses it and `--delete` removes it. `--id <uuid>` shows one with its instructions and runs.

Waiting for something to finish is no schedule. A worker runs `othrys task status waiting "<what>" [--until <time>]`, and Othrys wakes it.
