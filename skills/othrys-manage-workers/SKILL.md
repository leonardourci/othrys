---
name: othrys-manage-workers
description: Use when an Othrys task needs explicit worker settings or its worker cannot continue.
user-invocable: false
metadata:
  internal: true
---

# Titan workers

`othrys task create` starts its worker in the same action. Name the dispatch level with `--level simple|medium|hard|premium`, or pass explicit owner settings with `--harness`, `--account`, `--model`, `--effort` or `--fast`. Othrys picks the account and model from the level, skips accounts outside the Titan's `use` list or out of quota, and records the pick on the card (`agent:` and `skipped:` lines in `state.md`). Inspect the launch receipt; if a level or login blocks it, report that blocker without choosing a different account or model on the owner's behalf.

Before retrying an uncertain send, inspect the task's task.log and worker.log for the original saved message. Native delivery observations are not history facts, so these logs cannot confirm an uncertain native send. Send the original text with the same `--idempotency-key` used for the first attempt. For a new instruction, use `othrys send --task <task> --text "<instructions>" --idempotency-key <new-key> --titan <id>`.

Change dispatch rules and accounts in `settings.json` with `othrys-change-settings`. Workers run with full access and ask for decisions in plain messages. Use the UI for worker tools, queues and session controls. Recorded completion and landing rules still govern task completion. Ask the owner when the assigned worker cannot proceed through the available controls.
