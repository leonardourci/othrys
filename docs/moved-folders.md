# Moved folders

[Back to Development](development.md)

Files keep their name when a folder moves, so take the old path and change its start. `git log --follow <new path>` shows a file's history from before its move.

| Old | New |
|---|---|
| `server/` | `apps/server/` |
| `ui/` | `apps/web/` |
| `shells/desktop/` | `apps/desktop/` |
| `shells/mobile/` | `apps/mobile/` |
| `scripts/shells/` | `scripts/desktop/`, and for Android `scripts/mobile/` |
| `hook-program/` | `apps/hook/` |
| `scripts/hook-program/` | `scripts/hook/` |
| `eslint/` | `scripts/eslint/` |
| `setup/config/` | `apps/server/workers/`, the two `.example.json` files |

In imports nothing changed: `#tasks/model.ts` is `apps/server/tasks/model.ts` and `#web-tasks/card.tsx` is `apps/web/src/tasks/card.tsx`.

An open branch takes a move in with `git -c merge.directoryRenames=true merge origin/main`, which also moves the files the branch added.
