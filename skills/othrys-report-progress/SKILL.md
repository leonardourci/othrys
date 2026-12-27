---
name: othrys-report-progress
description: Report progress on an assigned Othrys task through its worker.log file.
user-invocable: false
metadata:
  internal: true
---

Append one complete line to the worker log named in your task header (`$OTHRYS_TASK_DIR/worker.log` at launch): `needs-you: <message>`, `blocked: <why>`, `done: <summary>`, `waiting: <what> [until <ISO time or minutes>]`, `reply: <plain text>`, `link: <url or document path> <label>`, or `note: <progress>`. The commands `othrys task status <done|waiting|needs-you|blocked> "<text>" [--until <ISO time or minutes>]`, `othrys task note "<text>"`, `othrys task link <url or document path> "<label>"` and `othrys task reply "<text>"` append the same line for you, check it, and explain a mistake; they find your task from your session's environment, or take `--task`, so a sub-agent can run them too. Writing the line by hand works the same. Only the worker and its sub-agents write this file. Othrys observes running and idle automatically. Ask in plain text; the harness's built-in user-input tools are disabled.

A question or plan for Titan is `reply: <question>`: it wakes Titan with its plain text and never counts as a final status, so end the turn on `waiting: Titan: <what>` after it. Use `needs-you` only for what the owner alone can decide or do, such as a sign-in, money, a real release or a choice of taste. It marks the card for the owner and does not wake Titan; any later worker line except a `waiting`, `note` or `link` of the same turn clears it, and so does the next message to the worker from Titan or the owner.

Before ending a turn, make its latest line `done`, `needs-you`, `blocked` or `waiting`, written since that turn started. A later `note`, `link` or `reply` cancels a declared wait, so finish with a fresh status line when you are still waiting. Othrys reminds you once about a missing final line, then keeps one open item for Titan. Repeated observations update that item.

Use `waiting: owner: <what>` while you wait for the owner's feedback. This form, `needs-you` and `--to-owner` messages never wake Titan by themselves; they join the list delivered with the owner's next message. Other `waiting: <what> [until <ISO time or minutes>]` lines get one check at `until`, or after four hours without one, including after a restart. They then stay quiet in the open list until the worker writes another line. A foreground listener with an unexpired wait needs no nudge. A `done` line still follows the task's landing checks; only Titan or the owner marks the task done or cancelled. See [Worker reporting](../../docs/othrys.md#read-records-and-report-through-files).

Wait for CI in the foreground because nothing wakes you when it finishes. In a project that uses deslop, start it with `--detach` right after pushing, never under `heavy-run` and without a watcher of your own: it waits for the repository's checks, and Othrys wakes you when it passes, asks something, fails or stops. Write `waiting: deslop on <pull request>` and end your turn. Use `deslop answer` for routine questions, including those tagged `[blocker]`. Ask Titan about unsettled product or design choices with a `reply` line, and follow the task header for permissions.

Save research, designs, guides and notes in `$OTHRYS_HOME/documents/`. Copy and fill in the header from `$OTHRYS_HOME/documents/TEMPLATE.md`. Append `link: <path> <label>` to your `worker.log` so the task's card links to the document: a `.md` or `.html` file in `documents/` of the Othrys home or of the task's own folder, such as `documents/<name>.md` or its full path.

Background jobs must report completion with `othrys send --task "$OTHRYS_TASK" --titan "$OTHRYS_TITAN" --text "<command, exit code and log path>"` (or the runner's existing notification) and must never write `worker.log`. A tmux session you start has these variables too, and Othrys tells you when it ends while you wait, in case its message did not come. When a job sets its own `OTHRYS_HOME`, send with yours.

`pkill`, `killall` and `tmux kill-server` stop only what your own session started and name what they left alone. Put options before the pattern: on a Mac every word after it is one more pattern. To stop one other program on purpose, use `kill <pid>`.
