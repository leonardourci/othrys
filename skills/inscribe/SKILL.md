---
name: inscribe
description: Use when the owner asks Titan to preserve durable preferences and project know-how before a reset.
user-invocable: true
metadata:
  internal: true
---

# Inscribe

Inscribe saves what a fresh Titan cannot read from the board: the owner's standing preferences and rules, settled decisions about how to work, and durable project know-how such as how a repository, its CI and its deploys work and standing worker notes. Never save task state. Task cards, their logs and the project columns already hold what is open, pending, running, merged or waiting, so leave out open work, task status, pull requests, pending questions and links to resume.

Read this Titan's titan.log, the relevant tasks' task.log files and the optional snapshot.json to find that durable context. Logs are authoritative; the snapshot may be older. Preserve record IDs and file scope. Follow recorded transcript paths for complete agent replies. When the request names a project, focus on that project. Read `worker.log` for worker reports. Keep owner instructions separate from worker recommendations.

Read the current owner, Titan and relevant project memory from `owner/memory.jsonl`, the assigned `owner/poleis/<polis>/memory.jsonl`, this Titan’s titan.log, and the project memory logs named in your context. All paths are under the selected OTHRYS_HOME (default `~/.othrys`). Compare the saved records with what you found and keep each fact at its narrowest scope. Return a durable summary and identify additions, replacements and removals that still need to be saved, including removals of saved records that only hold task state. Leave the saved records untouched.
