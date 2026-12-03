---
name: othrys-report-progress
description: Report progress on an assigned Othrys task through its worker.log file.
user-invocable: false
metadata:
  internal: true
---

Append one line to the worker log named in your current task header (`$OTHRYS_TASK_DIR/worker.log` at launch). Use `needs-you: <question>`, `blocked: <why>`, `done: <summary>`, `waiting: <what> [until <ISO time or minutes>]`, `link: <url> <label>`, or `note: <progress>`. Only the worker appends this file. Othrys observes running and idle automatically. A `needs-you` line saves a question for Titan, whose answer comes back to you. The `blocked` and `done` lines report to Titan. Titan or the owner can mark the task done. A `note` changes only the card's latest line. When your turn ends on something outside your control, such as CI or a review, write `waiting:`. Othrys first rechecks the wait 4 hours after the line, or sooner if you give an earlier `until` time. It rechecks every 4 hours after that until you write another line. If you end a turn that still owes a final line, Othrys reminds you once to write it. If the line is still missing when the stall delay passes, Othrys wakes Titan. Follow the task header for scope, questions, inbox messages and landing.
