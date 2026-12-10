---
name: othrys-manage-workers
description: Use when an Othrys task needs explicit worker settings or its worker cannot continue.
user-invocable: false
metadata:
  internal: true
---

# Titan workers

`othrys task create` starts its worker in the same action. Pass explicit owner settings with `--harness`, `--account`, `--model`, `--effort`, `--mode`, `--fast` or `--rule`. Inspect the launch receipt; if a rule or login blocks it, report that blocker without choosing a different account or model on the owner's behalf.

Before retrying an uncertain send, inspect the task's task.log and worker.log for the original instruction ID. Native delivery observations are not history facts, so these logs cannot confirm an uncertain native send. Send the original text with the same `--idempotency-key` used for the first attempt. For a new instruction, use `othrys send --task <task> --text "<instructions>" --idempotency-key <new-key> --titan <id>`.

Change dispatch rules and accounts in `settings.json` with `othrys-change-settings`. A worker waiting on a permission request stays stopped until someone answers it: read the request in its `task.log`, then run `othrys task permission <task> <request> allow|deny --reason "<why>" --titan <id>` within the authority you already have. Claude Code asks even in bypass mode when it cannot rule out a dangerous `rm`, often because the command uses backticks or `$( )`. Use the UI for worker tools, queues and session controls. Recorded completion and landing rules still govern task completion. Ask the owner when the assigned worker cannot proceed through the available controls.
