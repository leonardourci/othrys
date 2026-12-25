---
name: othrys-manage-workers
description: Use when an Othrys task needs explicit worker settings or its worker cannot continue.
user-invocable: false
metadata:
  internal: true
---

# Titan workers

`othrys task create` starts its worker in the same action. For creation or `othrys task start`, pass `--level simple|medium|hard|premium` or the owner's explicit `--harness`, `--account` or `--model`. Use `--effort` or `--fast` only to adjust that choice. Premium is for what the owner asks for; `--ask "<exact owner words>"` is an optional quote. `othrys dispatch` lists every level with its description, its models in order with account and effort, the efforts each model takes, and which one starts now and why others are skipped; `othrys dispatch --level <level>` shows one level's pick without starting anything, and `--prefer '<json>'` shows the agent the owner named; `othrys help dispatch` lists its flags. The folder of the task decides its polis, and the polis decides the accounts: a start takes the one with the most quota to spare, and accounts that read as signed out or out of quota go last. A start on an account outside the polis does not happen; the message names the polis, its folder and its accounts. Do what fits the owner's request: confirm with them, use one of the polis's accounts, or run that one task with `--account <name> --once`, which changes no setting. An owner who already asked for that account has agreed. The card records the pick, skipped accounts and any warnings in `state.md`. Inspect the launch receipt. A usage limit never refuses a start or a message: Othrys tries it at once, and when the provider refuses, the work waits on its card and Othrys tries again every few minutes, subject to owner pauses. To move a stopped task to another account, run `othrys task start <task> --account <name>` or `--level <level>`; it continues from the previous session. See [account quota waits](../../docs/othrys.md#stop-and-resume). If a level or login blocks the start, report it without choosing another account or model on the owner's behalf.

Before retrying an uncertain send, inspect the task's task.log and worker.log for the original saved message. Native delivery observations are not history facts, so these logs cannot confirm an uncertain native send. Send the original text with the same `--idempotency-key` used for the first attempt. For a new instruction, use `othrys send --task <task> --text "<instructions>" --idempotency-key <new-key> --titan <id>`.

Change dispatch rules and accounts in `settings.json` with `othrys-change-settings`. Workers run with full access and ask for decisions in plain messages. Use the UI for worker tools, queues and session controls. Recorded completion and landing rules still govern task completion. Ask the owner when the assigned worker cannot proceed through the available controls.
