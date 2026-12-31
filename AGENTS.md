# Othrys contributor guide

Othrys is a deterministic view of every agent and its work in Titans, with a small plain CLI named `othrys`.

Vocabulary: Othrys is the app, a **Titan** holds its tasks (always say Titan), and search is the **Oracle**. Before a compaction or reset, **inscribe** saves durable preferences and project know-how into the memory files. Task state stays on the board and in task logs. Everything else uses its plain name.

## Platform code

Share one UI in `apps/web/` across platforms. Use platform-specific code only when needed.

| When | Rule |
| --- | --- |
| A platform needs a separate implementation | Put `.web.ts`, `.android.ts`, `.ios.ts` or `.desktop.ts` variants beside the base `.ts` file and give them the same public contract. Use `.tsx` for components and `.desktop` for Electron. Import the base path including its extension, for example `./device-feedback.ts`. |
| A line or a few props vary by platform | Keep the difference inline and put all platform detection in `apps/web/src/shared/platform.ts`. |
| Layout changes with screen size | Choose the layout by width through one shared hook. |
| A control appears on hover | Keep the control visible when hover is unavailable and make it usable by touch. |
| A platform needs a native shell | Put Electron in `apps/desktop/` and Capacitor in `apps/mobile/`. Limit shells to host integration and keep screens and components in `apps/web/`. |

Othrys runs in the browser, in a Mac Electron app that bundles or attaches to the local server, and in a Capacitor Android shell that loads the interface from the owner’s server. The shared connection/offline page lives in `apps/web/src/shell/`; shell folders hold only host integration. Build with `pnpm shell:desktop` or `pnpm shell:android`; see [App shells](docs/shells.md). iOS, `apps/web/src/shared/platform.ts` and platform file resolution are still unimplemented. Add them only when needed and verify that imports select the correct implementation.

## Build and test

Node 22.13 or newer (for the built-in `node:sqlite`; `pnpm deslop` needs 22.18), pnpm (the version is pinned in `package.json`) and, for the browser tests, Google Chrome.

```sh
pnpm install
pnpm run lint    # tsc --noEmit for the CLI and the web Titan, then ESLint
pnpm lint:fix    # ESLint --fix for spacing and line breaks; agents run it before committing
pnpm test        # builds the CLI and web Titan, then runs the Vitest suite
pnpm test:quick <files> # checks the types and runs only these test files on GitHub for the pushed branch; never the green check
pnpm test:quick --types # checks only the types there
pnpm test:quick --mac <files> # runs the focused checks on a GitHub Mac
pnpm run web:dev # Vite dev server for the Titan
```

For owner-facing trials in this repository, use an isolated `OTHRYS_HOME` and portless when installed: `OTHRYS_HOME=<dir> portless <name>.othrys othrys serve`. Choose a unique name, leave `--port` unset so Othrys uses portless's `PORT`, and give the owner the URL portless prints. Without portless, use `--port 0` and share the printed URL. Automated tests keep random ports. See [owner-facing trials](docs/development.md#owner-facing-trials).

Functions take one destructured object parameter; no-argument functions and signatures owned by external APIs keep their contracts.

Node runs the source directly through its type stripping, so source must stay erasable TypeScript (no enums or namespaces). Tests run on Vitest and never touch the real `~/.othrys`, Herdr, tmux or any real terminal: each test file gets a scratch home, native log files and random ports, and fixtures live in `tests/setup/fixtures/`. `docs/testing.md` describes the suite.

Every change to behaviour adds or updates tests for it; instruction-only and behaviour-preserving changes need none. Integration tests go in `tests/<feature>/`, a check of the real page in a file ending in `.browser.test.ts`. They run through real `othrys` commands and the page's data calls against a scratch home, with tricky edge cases in the same file. Shared setup goes in `tests/setup/`. The first line of every test file names the folders whose changes run it, such as `// Runs for: apps/server/tasks, apps/web/src/tasks` ([testing](docs/testing.md#which-tests-a-pull-request-runs)). A test must survive a rename or refactor that keeps behaviour; write no duplicate, cosmetic or snapshot tests. A bug fix starts with a test that reproduces the bug, and the PR shows that each new test of new or changed behaviour fails without its change.

## Layout

Name every skill as an action (a verb first, e.g. othrys-set-up, othrys-change-settings).

One folder per program in `apps/`, and inside it one folder per feature. A feature has the same name in `apps/server/`, `apps/web/src/` and `tests/`, and its code lives in its folder: no `core`, `utils` or `misc` for leftovers. Inside a feature, split a file when it holds unrelated concerns and keep closely related code together, as [follow-conventions](.agents/skills/follow-conventions/SKILL.md#files-and-concerns) describes. The root README introduces Othrys; usage and setup references live in `docs/`; tests and the test harness are described in `docs/testing.md`. Do not add speculative code.

When a path from an older document, task or branch is gone, look it up in [Moved folders](docs/moved-folders.md).

| Folder | Holds |
|---|---|
| `apps/server/cli/` | the `othrys` entry, its help and version, and the commands declared with `defineCommand` in `commands/`; how commands are declared, checked and answered |
| `apps/server/app/` | starting the server and its regular tick |
| `apps/server/connection/` | what travels between the page and the server: the socket and its resume, requests, page state; the page's commands in `apps/server/connection/commands/` |
| `apps/server/store/` | everything saved to disk: native event logs, in-memory state and the one writer, the closed event unions and the pure reducer, undo, home migrations, and the primitives below them (private folders, durable writes, spool files, event ids, `TitanError`) |
| `apps/server/tasks/` | tasks, cards and columns, holds and dependencies, and retention; delivery (links, outcomes, landing and merges) in `apps/server/tasks/delivery/` |
| `apps/server/workers/` | a task's worker: starting, stopping, resuming and moving it, its queue and its brief; the host that keeps agents running in `apps/server/workers/hosting/` |
| `apps/server/titan/` | Titan's identity, configuration, turns and session, its wakes, stalls, digest and review, and its commands; the folders and accounts of each Titan in `limit.ts`, their checks and changes beside it, and the guard that keeps its agents out of other Titans' files |
| `apps/server/chat/` | reading a conversation: transcripts and their catalog, threads, mentions, attachments and drafts; the `log-*` files save Titan's chat, from open pages and at startup, and hold the pager and the `titan chat` command |
| `apps/server/messages/` | messages to and from Titan and workers: sending, inboxes, replies, steering and worker logs; the owner's queued messages, with `titan queue` and `task queued`, in `apps/server/messages/queue/` |
| `apps/server/machines/` | the owner's machines: `machines.service.ts` reads each one from the `othrys-vitals` on it, and finds, adds and names them; it saves only their addresses, in `settings.json` |
| `apps/server/hypnos/` | the global Away switch and its journal, per-Titan preference files, reports and summaries, owned idle-sleep protection, sky time and notices through the existing Titan wake queue |
| `apps/server/memory/` | the Markdown memory files under the home (owner, workers, Titan and project) and `inscribe` |
| `apps/server/documents/` | the shared `documents/` folder, its header template, an HTML document as a page in the locked frame of a drawing, with its packed pages kept in `runtime/document-pages/`, and the migration from `research/` |
| `apps/server/drawings/` | drawings on a task: packing an HTML page and its local assets into one file, its versions in the task's folder, the `drawing` command and the locked address each version opens at |
| `apps/server/computer/` | [computer use](docs/computer-use.md): the MCP server agents reach windows through (`relay.ts`), the fixed rules (`rules.ts`), the owner's words (`owner-said.ts`), who has which window, stops, taking over and pictures (`computer.service.ts`), and the pinned Cua Driver (`driver.ts`) |
| `apps/server/programs/` | programs Othrys starts as processes of their own, such as the voice server: `programs.service.ts` starts one, finds it again after a restart, follows its events, replaces it when its file changed and stops it |
| `apps/server/projects/` | attached projects, their identity and refresh, disposable copies and their Git helpers |
| `apps/server/preferences/` | view and layout preferences and their commands |
| `apps/server/settings/` | `settings.json`, the one file every setting lives in: its JSON Schema (written out as `settings.schema.json`), reading, checking and writing it, its change lines, Titan state's view of it, the `settings` command and the one-time move from older homes |
| `apps/server/oracle/` | on-demand Oracle search over tasks, events and notes |
| `apps/server/accounts/` | accounts, their limits, levels and models, dispatch and spend; `usage.service.ts` reads each account once through the `AccountReading` interface and its `quota-axi` reader and shares it with dispatch, the composer and the usage window |
| `apps/server/task-sources/` | task sources, called external sources in the CLI, events and docs: the process and review results that workers claim |
| `apps/server/deslop/` | what [deslop](https://github.com/leonardourci/deslop) writes about its reviews: finding the runs of a task, telling a dead one from a running one, the lines in `state.md` and on the card, the review window's content, the message that wakes the worker and the notice at a merge; a project's configuration, which its own deslop reads, checks and saves, and the pull request and card of a change |
| `apps/server/runner/` | the runner, which holds the agents' sessions: `sessions.ts` is its side of the link and `client.ts` Othrys's, with an agent's inputs in `session-inputs.ts` and its events in `event-stream.ts`; `frames.ts` lists what both sides send and `local.ts` joins them in one process; `program.ts` is the runner as a program of its own, `server.ts` its door, `history.ts` what it remembers for the next Othrys, and `connection.ts` how Othrys starts, finds, reaches and stops it; also the framed TCP link, the hub's runner door, the runner's dial loop and `othrys runner start` |
| `apps/server/routine-helper/` | the routine helper: its state, leases, runner and commands |
| `apps/server/setup/` | setup checks, the hook and skill installers, skill names, the login service and the `integrations` command |
| `apps/server/upgrade/` | `/upgrade`: the queue, runner and restart |
| `apps/server/changelog/` | changelog notes: the template's sections, reading, checking and formatting a note, joining notes into a release, and the `changelog.json` the page's What's new window reads |
| `apps/server/github/` | GitHub: the one door to its API, pull requests, merge evidence and repository state |
| `apps/server/hooks/` | what the hooks report: taking it in, reading terminal sessions and usage from it, and their reply delivery |
| `apps/server/agents/` | driving coding agents through native providers, ACP v1 or a configured command: their catalog, processes, turns, tools and transcripts, and compaction in `apps/server/agents/compaction/` |
| `apps/web/` | the React + Vite + Tailwind Titan: its page shell in `apps/web/src/app/`, shared UI primitives in `apps/web/src/shared/ui/`, and one folder per feature beside them |
| `apps/desktop/`, `apps/mobile/` | Electron desktop and Capacitor Android hosts; UI stays in `apps/web/` |
| `apps/hook/` | the hook Othrys installs in Claude Code and Codex, one small Rust program |
| `apps/vitals/` | `othrys-vitals`, a small Rust program of its own that says how a computer is doing: cores, heat, memory, disk and battery |
| `apps/voice-server/` | `othrys-voice-server`, a Rust program of its own that turns recorded speech into text on this computer |
| `setup/` | example account and dispatch settings |
| `skills/` | the agent skills shipped with the CLI: `othrys-use-cli`, `othrys-report-progress`, `othrys-schedule`, and Titan's `othrys-orchestrate` contract with its detail skills (`othrys-manage-workers`, `othrys-arrange-columns`, `inscribe`, `othrys-set-up`, `othrys-set-up-remote-access`, `othrys-change-settings`) |
| `scripts/desktop/` | desktop builds, AppImage and Debian packaging, installer scripts and release download names |
| `scripts/build/` | `pnpm run build`, which builds beside `dist` and replaces it only after the build passed; `bundle-program.ts` puts the copies of `othrys-vitals` and the voice server in a build |
| `scripts/hook/` | puts the hook program's copies in a build |
| `scripts/voice-server/` | builds the voice server on this computer |
| `scripts/settings-schema/` | `pnpm settings-schema`, which writes `settings.schema.json` from `apps/server/settings/schema.ts` |
| `scripts/fixtures/` | `pnpm refresh-agent-fixtures`, which records the agent sessions the fakes replay |
| `scripts/ci/` | `test-scope.ts`, which chooses a pull request's test files, `test-parts.ts`, which shares them over CI machines, `code-fingerprint.ts`, which tells whether the code changed since tests passed, `name-retried-tests.ts`, which names in CI the tests that passed only when run again, `quick-tests.ts`, which runs focused checks on a GitHub Linux or Mac machine, and `share-machines.ts`, which approves waiting pull requests as machines get free |
| `scripts/changelog/` | `pnpm changelog`: `new`, `check [--fix]` and `release` for the changelog notes, and `pnpm changelog:check-merge-back` to verify patch-note consolidation |
| `scripts/trial/` | guarded copies and their macOS sandbox, stand-in runner trials, restart controls and isolation probes |
| `scripts/migrations/` | one-time home migrations, run by hand with the server stopped, such as `pnpm migrate-session-turns` |
| `tests/` | the test suite: one folder per feature, driving a real server through `othrys` and the page's data calls, with its few checks of the real page in `<name>.browser.test.ts`; `desktop/`, `mobile/` and `repository/` (CI, lint and releases) beside them, and the shared setup, fakes and fixtures in `setup/` |
| `changelog/` | `template.md` (the sections of a note), `voice.md` (how a note sounds), `release-template.md`, the notes of unreleased pull requests in `next/` and one file per release |
| `docs/media/` | the README and release film posters and screenshots |

Repo skills for contributors live in `.agents/skills/`; `.claude/skills` links to it. Before adding or changing a hook, read [othrys-write-hooks](.agents/skills/othrys-write-hooks/SKILL.md). Before adding or changing a log line, read [write-logs](.agents/skills/write-logs/SKILL.md). Before adding a program that Othrys starts or asks, read [build-integration](.agents/skills/build-integration/SKILL.md). Before adding a script or making one faster, read [write-script](.agents/skills/write-script/SKILL.md). For pull requests, follow [write-pull-request](.agents/skills/write-pull-request/SKILL.md). When the owner asks for a release, follow [ship-release](.agents/skills/ship-release/SKILL.md). Run `pnpm deslop` on committed work pushed to an open PR before readiness. It reviews and fixes the branch with the instructions in `deslop.config.json`, runs the quick local checks, waits for required CI and marks the commit; see [Development](docs/development.md#verification).

Every review, your own pre-PR pass included, has three parts that all block the merge: bugs, tests (each test fails when its behaviour breaks, nothing user-facing uncovered) and simpler (the clearest way to get the result: no copy of what exists, no dead code, one place for each rule, nothing the stack already provides, nothing that needs a comment to follow). A "looks off" item you can't prove still blocks: fix it or write in the PR why it stays. `write-front-end` also applies to changes under `apps/web/`, with the rules in [UI standards](docs/ui-standards.md).

CodeRabbit is the on-request challenger before merge, replacing a separate agent challenger review, and reviews all three parts. Once a PR is green and ready for review, only the owner or Titan requests it; resolve or answer its comments. The configured review skills still apply. Follow the [CodeRabbit review flow](CONTRIBUTING.md#coderabbit-challenger-review); `pnpm deslop` neither requests nor requires CodeRabbit.

## Design rules

- Othrys is a view plus a reply queue over existing tools. Othrys runs the agents it is asked to start; Titan still decides what to do. `task start` runs Claude Code through the Agent SDK or Codex through its app-server in the runner, a process of its own that outlives a restart of the Othrys server; Othrys stops them when it stops for good and resumes a turn it cut from the saved session when it starts again; a start can instead go through the Titan's own command, and Othrys never watches over those.
- Othrys warns and never blocks because of a limit, heat or a busy computer: it says the fact once and work goes on. Only a rule that protects data or another Titan's files refuses something.
- The server (`othrys serve`) is the only writer of Titan state, and `othrys` is its client: every command except `serve`, `setup` and help runs in the server. Othrys keeps state in memory and saves decisions to `titan.log` and per-task `task.log` files through one ordered queue. Acknowledgements follow durable file writes. Derived state files in each folder cache folded state and byte positions; task folders determine Titan membership. Each turn start, resume and end of a session that belongs to a task or the Titan is saved in that task's `activity.log`, or the Titan's `activity.log`, naming the session, harness, model, effort and account that ran it and its transcript position; turn records are not folded into the logs' state, and a restart sets each session's turn fields from its last record; what Titan has read and which instructions a worker took are saved once observed too. Other observations stay in memory, and a restart reads each transcript only from its last saved turn record. Sessions that belong to no task and no Titan are followed only in memory: nothing about them is saved or read at a restart.
- The reducer is pure and deterministic: no I/O, clock or randomness inside it. Applying the same changes to the same starting state gives the same Titan. Restart loads the saved state files and each log tail, then reads each transcript from its last saved turn record.
- No AI model calls or model tokens anywhere in the Titan's logic. Oracle searches tasks, events and notes with a derived SQLite index, never agent transcripts. Queries catch up only unread events; no index work runs in the background. The server's only token is a local per-install auth token for writes. The browser reads Titan state, shared settings, agent activity, conversation pages and command receipts through one authenticated WebSocket. Reconnect resumes retained home changes by epoch and sequence, with a fresh snapshot when the cursor is unavailable.
- Hooks are fast and always exit 0, and they never wait on a network call, browser or model. They print nothing, with two exceptions: the session-start hook prints a short summary of the Titan's open work for the session's project, and a rule that blocks a tool call prints the harness's own denial with its reason.
- Web Push and its VAPID keys go through `apps/server/notifications/send.ts`; import `web-push` only there. Tests fake its outbound network boundary and never send to real push services.
- GitHub is called only through `githubApi` and `githubQuery` in `apps/server/github/api.ts`: every call is one `gh api -i`, so an unchanged REST read costs nothing, a refusal is waited out and an error carries GitHub's own status. Canary builds are downloaded with `gh run download`.
- The CLI handles immediate actions with plain text output and optional `--json`. Titan and workers read each task's derived `state.md` first. For history, they read `titan.log`, `tasks/<task>/task.log` (a new task's folder is `<YYYY-MM-DD>-<HHMM>--<uuid>`, a sub-task's sits in its parent's `subtasks/`), the relevant `activity.log` and `worker.log`. Workers append their assigned `worker.log`.

## Runtime data

An Othrys home is `~/.othrys`, or `$OTHRYS_HOME` when set. `settings.json` holds every setting, which the owner and agents may edit directly, and `settings-changes.jsonl` one line per applied change. `memory/` holds the Markdown memory files. `usage/` holds the spend ledger, one append-only file per month. `ran/` holds what ran, one derived file per day. Each `titans/<titan>/` holds `titan.log`, `activity.log`, derived `state.json` and `runtime.json`, `tasks/<task>/task.log` and `activity.log`, the task's `worker.log`, derived `brief.md`, `state.md` and `task.json`, `oracle.db` (a derived search index), transcript cursors, spool files and `agent/`. Copies live under the home’s `copies/`; stable worker runtime files live under `runtime/tasks/<task>/`. Moving a task renames its folder while preserving its captured report path. New installations start in an empty home. Nothing at runtime writes inside the repository.
