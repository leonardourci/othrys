---
name: othrys-report-progress
description: Report progress on an assigned Othrys task through its worker.log file.
user-invocable: false
metadata:
  internal: true
---

Append one complete line to the worker log named in your task header (`$OTHRYS_TASK_DIR/worker.log` at launch): `needs-you: <message>`, `blocked: <why>`, `done: <summary>`, `waiting: <what> [until <ISO time or minutes>]`, `reply: <plain text>`, `link: <url> <label>`, or `note: <progress>`. Only the worker appends this file. Othrys observes running and idle automatically. Ask in plain text; the harness's built-in user-input tools are disabled. A `needs-you` line sets the card's status and wakes Titan; any later worker line clears that status, and the next message to the worker from Titan or the owner clears it. A `reply` wakes Titan with its plain text and never counts as a final status.

Before ending a turn, make its latest line `done`, `needs-you`, `blocked` or `waiting` to explain why you are idle. Use a line written since the latest turn started; an untimed wait keeps its four-hour cadence across later silent turns. An unanswered message to the owner pauses worker-stopped alarms. A later `note`, `link` or `reply` cancels a declared wait, so finish with a fresh status line when you are still waiting. Othrys reminds you once when a turn ends without one, then alarms Titan after four minutes and every ten minutes while the idle turn stays unexplained. Each alarm carries its count; from the third, Titan must inspect your transcript and processes before nudging you. If reminded, report without repeating work or side effects.

Use `waiting:` when your turn ends on something outside your control, such as CI or a review. While you are idle, Othrys rechecks the wait after four hours or at an earlier `until`, then every four hours until you write another line. A running turn postpones the recheck without resetting its deadline. A `done` report remains subject to the task's landing and pull request checks; only Titan and the owner mark a task done or cancelled. Follow the task header for scope, inbox messages and landing. See [Worker reporting](../../docs/othrys.md#read-records-and-report-through-files) for review and check reminders.

A document you write (research, design, guide, notes) goes in `$OTHRYS_HOME/documents/` and starts with the header from `documents/TEMPLATE.md` (title, kind, titan, task, optional project, date); the rest is free. Report its path with `link: <path> <label>` so the task's card links to it.

Background jobs must report completion with `othrys send --task "$OTHRYS_TASK" --titan "$OTHRYS_TITAN" --text "<command, exit code and log path>"` (or the runner's existing notification) and must never write `worker.log`.
