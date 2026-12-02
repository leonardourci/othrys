---
name: inscribe
description: Use when the owner asks Titan to preserve durable preferences and project know-how before a reset.
user-invocable: true
metadata:
  internal: true
---

# Inscribe

Propose memory for the owner's standing preferences and rules, settled decisions about how to work, and durable project know-how. Project know-how includes repository workflows, CI, deploys and standing instructions for workers. Leave open work, task status, pull requests, pending questions and resume links on the board and in the task logs.

When the owner names a project, focus on that project. Look for durable context in this Titan's `titan.log`, relevant `task.log` and `worker.log` files, and the optional `snapshot.json`. Trust the logs if they differ from the snapshot. Follow recorded transcript paths when you need the full reply. Preserve record IDs and file scope. Keep owner instructions separate from worker recommendations.

Read existing memory from the Markdown files under `memory/`: `owner.md`, the assigned `poleis/<polis>.md`, this Titan's `titans/<titan>.md` and the relevant `projects/<name>.md`. Resolve all paths under `OTHRYS_HOME` (default `~/.othrys`). Summarize what you found and propose memory changes at the narrowest scope for each fact. If a record mixes durable context with task state, propose a replacement containing only the durable context. Propose removing records that contain only task state. Leave the saved records untouched.
