---
name: othrys-report-progress
description: Report progress on an assigned Othrys task through its worker.log file.
user-invocable: false
metadata:
  internal: true
---

Append one complete line to the worker log named in your task header (`$OTHRYS_TASK_DIR/worker.log` at launch): `needs-you: <message>`, `blocked: <why>`, `done: <summary>`, `waiting: <what> [until <ISO time or minutes>]`, `reply: <plain text>`, `link: <url> <label>`, or `note: <progress>`. The commands `othrys task status <done|waiting|needs-you|blocked> "<text>" [--until <ISO time or minutes>]`, `othrys task note "<text>"`, `othrys task link <url> "<label>"` and `othrys task reply "<text>"` append the same line for you, check it, and explain a mistake; they find your task from your session's environment, or take `--task`, so a sub-agent can run them too. Writing the line by hand works the same. Only the worker and its sub-agents write this file. Othrys observes running and idle automatically. Ask in plain text; the harness's built-in user-input tools are disabled. A `needs-you` line sets the card's status and wakes Titan; any later worker line clears that status, and the next message to the worker from Titan or the owner clears it. A `reply` wakes Titan with its plain text and never counts as a final status.

Before ending a turn, make its latest line `done`, `needs-you`, `blocked` or `waiting` to explain why you are idle. Use a line written since the latest turn started; an untimed wait keeps its four-hour cadence across later silent turns. An unanswered message to the owner pauses worker-stopped alarms. A later `note`, `link` or `reply` cancels a declared wait, so finish with a fresh status line when you are still waiting. Othrys reminds you once when a turn ends without one, then alarms Titan after four minutes and every ten minutes while the idle turn stays unexplained. Each alarm carries its count; from the third, Titan must inspect your transcript and processes before nudging you. If reminded, report without repeating work or side effects.

Use `waiting:` for a review, the owner or a set time. While you are idle, Othrys rechecks the wait after four hours or at an earlier `until`, then every four hours until you write another line. A running turn postpones the recheck without resetting its deadline. A `done` report remains subject to the task's landing and pull request checks. Only Titan and the owner mark a task done or cancelled. Follow the task header for scope, inbox messages and landing. See [Worker reporting](../../docs/othrys.md#read-records-and-report-through-files) for review and check reminders.

Wait for CI in the foreground because nothing wakes you when it finishes. Start deslop right after pushing, never under `heavy-run`. It waits for the repository's checks. Use `deslop answer` for routine questions, including those tagged `[blocker]`. Ask Titan about unsettled product or design choices and follow the task header for permissions.

Save research, designs, guides and notes in `$OTHRYS_HOME/documents/`. Copy and fill in the header from `$OTHRYS_HOME/documents/TEMPLATE.md`. Append `link: <path> <label>` to your `worker.log` so the task's card links to the document.

Background jobs must report completion with `othrys send --task "$OTHRYS_TASK" --titan "$OTHRYS_TITAN" --text "<command, exit code and log path>"` (or the runner's existing notification) and must never write `worker.log`.
