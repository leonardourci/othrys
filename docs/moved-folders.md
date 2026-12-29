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
| `voice-server/` | `apps/voice-server/` |
| `scripts/voice/` | `scripts/voice-server/` |
| `scripts/vitals/bundle.ts` | `scripts/build/bundle-program.ts` |
| `eslint/` | `scripts/eslint/` |

In imports these moves changed nothing: `#tasks/model.ts` is `apps/server/tasks/model.ts` and `#web-tasks/card.tsx` is `apps/web/src/tasks/card.tsx`.

Git does not move files it ignores. If you build the Android app and keep its SDK path in `shells/mobile/android/local.properties`, copy that file to `apps/mobile/android/`. A voice server you built yourself stays in `voice-server/target/`, where Othrys no longer looks: run `pnpm voice:build` again.

## Folders taken apart

Here the files of one folder went to several, and the imports with them: `#web-titan/composer.tsx` is now `#web-chat/composer.tsx`. A file keeps its name, so `git ls-files '*/composer.tsx'` finds it.

| Old | New |
|---|---|
| `apps/web/src/titan/` | `apps/web/src/chat/`, except `titan-agent.tsx`, `titan-head.tsx` and `titan-title.tsx`, which stay |
| `apps/server/integrations/` | `github/` to `apps/server/github/`, `hooks/` to `apps/server/hooks/`, `command/run.ts` to `apps/server/agents/run-command.ts`, `cli.ts` to `apps/server/setup/integrations-cli.ts` |
| `apps/web/src/models/`, `apps/web/src/usage/` | `apps/web/src/accounts/` |
| `apps/web/src/workers/` | the account and model pickers, dispatch and usage to `apps/web/src/accounts/`; what shows an agent and its settings to `apps/web/src/agents/` |
| `apps/web/src/app/` | the `connection*` files and `pending-state.ts` to `apps/web/src/connection/`, the `polis-*` and `titan-*` files to `apps/web/src/titan/`; the rest stays |
| `apps/web/src/core/`, `apps/web/src/whats-new/` | `platform.ts` to `apps/web/src/shared/`, `whats-new.tsx` to `apps/web/src/changelog/` |
| `apps/server/titan/` | what reads a conversation (history, transcripts, threads, drafts, mentions, images) to `apps/server/chat/`; `chat-queue.ts`, `processed-cli.ts`, `received.ts`, `send-cli.ts`, `task-messages.ts` and `update-queue.ts` to `apps/server/messages/`; the `inscribe-*` files to `apps/server/memory/`; the rest stays |
| `apps/server/chat/` | stays; `capture.ts`, `cli.ts`, `read.ts` and `rows.ts`, which save the chat, now start with `log-`: `rows.ts` is `log-rows.ts`; `backfill.ts` is gone |
| `apps/server/workers/` | what drives Claude, Codex and Pi, `compaction/` included, to `apps/server/agents/`; accounts, limits, levels, dispatch and spend to `apps/server/accounts/`; replies, inboxes, steering and worker logs to `apps/server/messages/`; what starts, stops and queues a worker stays |
| `apps/server/usage/` | `apps/server/accounts/` |
| `apps/server/message-queue/` | `apps/server/messages/queue/` |
| `apps/server/core/` | starting the server to `apps/server/app/`; the page's socket, requests and state to `apps/server/connection/`, where `server-commands/` is `commands/`; events, the writer, the reducer and undo to `apps/server/store/`; the command registry to `apps/server/cli/`; `hosting/` to `apps/server/workers/hosting/`; `diagnostics.ts` and `log-line.ts` to `apps/server/diagnostics/`; a few single files to `tasks/`, `titan/`, `workers/` and `agents/` |
| `tests/*.test.ts` | `tests/<feature>/`, under the feature's name in `apps/server/`; `desktop/`, `mobile/` and `repository/` hold the rest |
| `tests/browser/` | beside the other tests of the feature, as `<name>.browser.test.ts`; `page.ts`, `titans.ts` and `chat-frames.ts` to `tests/setup/browser/` |

## Open branches

An open branch takes a move in with `git -c merge.directoryRenames=true merge origin/main`, which also moves the files the branch added.
| `apps/server/poleis/` | the rule, its checks, its changes and the file guard to `limit.ts`, `limit-check.ts`, `limit-edit.ts` and `file-guard.ts` in `apps/server/titan/`; the one-time move to `apps/server/settings/poleis-move.ts` |
| `apps/web/src/poleis/` | the bar, the Titan window and the Settings page to `apps/web/src/titan/`; `add-menu.tsx` and the chips to `apps/web/src/shared/ui/`; `memory-tiles.tsx` to `apps/web/src/memory/` |
