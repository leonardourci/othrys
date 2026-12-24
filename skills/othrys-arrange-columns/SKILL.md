---
name: othrys-arrange-columns
description: Use when arranging project rows and tasks in the Othrys UI.
user-invocable: false
metadata:
  internal: true
---

# Arrange the Titan

Attach and detach projects in `settings.json` with `othrys-change-settings`. Use the UI to order project rows, open and close them, group projects, nest or order tasks, and move an Ideas card into a project by dragging it onto the project's row. Read this Titan's titan.log and the tasks' task.log files for current placement. The optional snapshot.json is a cached view and may be older than the logs.

Running and idle come from sessions; workers append their status and links to worker.log. Completion follows the task's landing rules. Do not edit the snapshot or canonical logs to change placement.
