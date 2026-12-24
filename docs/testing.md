# Tests

The suite runs on [Vitest](https://vitest.dev). Most of it drives a real Othrys server the way its users do: the owner and the agents through the built `othrys`, the page through its resumed WebSocket. The browser checks open the real page in Chrome or in Playwright's Chromium and WebKit. Touch emulation covers pointer events and media queries. It does not show the native iOS selection menu or handles.

```text
tests/
├── <area>.test.ts      one file per area: its integration tests and its tricky edge cases
├── browser/            targeted checks in isolated headless browsers
└── setup/              the shared setup: scratch files, the server, fake agents, fixtures
```

## Running

The targeted browser checks require an installed Chrome and Playwright's Chromium and WebKit (`pnpm exec playwright-core install chromium webkit`); they launch their own headless session with a scratch profile and never attach to an existing browser. The harnesses use pinned `playwright-core` and `chrome-devtools-axi` development dependencies.

Run:

```sh
pnpm test                                   # builds, then runs everything
pnpm exec vitest run tests/chat.test.ts     # one file, after a build
pnpm exec vitest run --project integration  # the integration suite
pnpm exec vitest run --project browser      # targeted browser checks
pnpm exec vitest run tests/browser/status.test.ts # shared status across the page and CLI
pnpm exec vitest run -t "outside hooks"         # tests whose name matches
```

The tests run the built CLI and serve the built page, so run `pnpm run build` after changing code under `server/` or `ui/` before a focused run. CI builds first.

Set `OTHRYS_KEEP_TEST_FILES=<folder>` to copy each run's scratch files there, without builds and `node_modules`, before they are deleted; CI does this and uploads the folder when a run fails.

Each test file runs in its own process with a scratch `HOME` and `OTHRYS_HOME`, native files, a `PATH` whose `claude`, `codex`, `gh`, `gh-axi`, `paseo`, `firstmate`, `herdr`, `tmux`, `quota-axi`, `launchctl`, `systemctl` and `brew` fail loudly, none of the calling shell's identity or settings, and a 1 GB heap for every Node process it starts. Integration files run on half the cores, longest first, leaving CPU and memory for their child processes. Browser checks run afterward on a quarter of the cores. The tests in each file run in a random order: the run prints its seed, and `--sequence.seed=<seed>` repeats that order. Most files share their server between tests, so each test sets up what it needs and must pass alone and in any order.

`projects.test.ts` starts a fresh server and home per test so later cases start with an empty copy pool and no earlier workers or pull request followers. The reservation race uses real repositories and worktrees. Its Git shim pauses the first matching status check until the test closes the socket, and sends other commands straight to Git.

## Which tests a pull request runs

On a pull request, CI runs only the test files for what the pull request changes; every push to `main` runs them all, and canary follows only a `main` commit whose full run passed. `tests/scope.json` holds the map:

- `always` lists the basics every run checks: the server starts, a Titan opens, a message gets its reply, a card is created and starts its worker, and an upgrade restarts onto its build.
- `paths` maps a folder or file to test names, written without `tests/` and `.test.ts`, such as `browser/cards`. A name ending in `*` takes every test it starts, and `*` alone takes every test file. A changed path uses its longest matching entry.
- A `server/<name>` or `ui/src/<name>` entry also takes the tests named after its folder: `<name>`, `<name>-*`, `browser/<name>` and `browser/<name>-*`. List only the tests whose names differ.
- A changed test file always runs.

When in doubt the run takes everything. A change to shared code (`server/core`, `server/store`, `server/cli`, `tests/setup`) and any file no entry covers, such as build, lint, CI and package files or `tests/scope.json` itself, runs every test file. Markdown outside `skills/` chooses no tests of its own.

`scripts/ci/test-scope.ts` makes the choice, and the Test scope job's summary lists each chosen file with the change that chose it. `pnpm run lint` and CI's lint step run `node scripts/ci/test-scope.ts --check`, which fails when a `server/` or `ui/src/` folder has no entry, a test file is in no entry, or an entry names a path or test that is gone, so a new feature folder or test file gets its entry in the same pull request.

## Test parts

CI shares the test files over parts, one GitHub machine each, so that every part takes about the same time. `Lint, build and tests` is part 1: it also runs lint and the unused-code check, waits for the `Tests part` jobs, fails unless each of them passed, and checks from their reports that every chosen file ran in exactly one part. Its summary lists each part's file count, test count and minutes. A failing part turns red at once while the others finish. A last job that only needs all parts would spare the minutes part 1 waits, about 6% of the machine time, but deslop gives up on a required check that is missing for three minutes.

`scripts/ci/test-parts.ts` plans one part per 6 minutes of tests, so a small choice stays on one machine. The times come from `tests/durations.json`, in seconds per file; a file missing there counts as average. A stale list only makes the parts uneven. When they drift apart, refresh it from a full green run on `main`:

```sh
gh run download <run-id> --pattern 'test-report-*' --dir <empty folder>
node scripts/ci/test-parts.ts durations <that folder>
```

A part that passed counts for later runs of the same pull request, even when its run was cancelled, as long as the code and the plan are the same. `scripts/ci/code-fingerprint.ts` compares the TypeScript files a pull request changes through the TypeScript parser, so comments and spacing outside JSX text do not matter, and neither does Markdown outside `skills/`, which chooses no tests. Comments that hold `@` or `#`, which tools may act on, count as code, and so do other file types and any file that does not parse, by their exact text. Lint, types, unused code and the build still run.

## Quick run on GitHub

To see a mistake before the full run ends, push your branch and name the test files to run:

```sh
pnpm test:quick tests/chat.test.ts tests/browser/cards.test.ts
```

It starts the `Quick tests` workflow for the pushed commit, waits for it and prints the log of a failure. It skips lint and the approval, never retries a failed test, and a new quick run replaces the branch's older one. It never counts as the green check: only `Lint, build and tests` does. Starting it needs write access to the repository and a branch that has `.github/workflows/quick-tests.yml`, so take in `main` once on an older branch.

## Tests that pass only when run again

In CI, each part's Tests step runs its failed tests once more with Vitest's `--lastFailed`, in a fresh process with its own scratch home and server. A test that fails again fails the job; unhandled errors and failures without a reported failed test or file also fail it. `scripts/ci/name-retried-tests.ts` names each test that failed and then passed, with its file and first error, as a warning on the check and under "Passed only when run again" in the job summary. Local runs never retry.

A green run with such a warning still needs follow-up. The PR's worker names each one, with its file, first error and the run link, in its ready-to-merge report, and Titan has it fixed in its own PR. A real bug in the app gets fixed; a test that fails only from timing while the app works gets deleted.

## Writing a test

Every change to behaviour adds or updates the tests for it; documentation-only and behaviour-preserving changes need none. A bug fix starts with a test that reproduces the bug. Before the PR is ready, revert the behaviour change in a throwaway copy, run each new test of that behaviour and see it fail; the PR's Validation names the test and what failed.

Add to the area's file, or start a new `tests/<area>.test.ts` for a new area. A shared server starts in `beforeAll`:

```ts
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test('a reply reaches the worker once', async () => {
  const titan = await othrys.titan()                       // a Titan of its own
  const folder = titan.folder({ name: 'app' })
  await titan.owner({ args: ['task', 'create', '--title', 'Ship it', '--key', 'ship', '--folder', folder] })
  await titan.owner({ args: ['task', 'start', 'ship'] })
  const worker = await titan.agent({ cwd: folder })       // the fake agent Othrys started there
  await titan.owner({ args: ['reply', 'ship', '--text', 'Update the install guide'] })
  await until({ what: 'the reply', check: () => worker.received.some(text => text.includes('Update the install guide')) })
})
```

- `titan.task({ key })` reads a task as `task show` prints it. `titan.startTask({ key, harness })` creates a task, starts its worker and waits for the launch turn and the Codex report follow-up, when using Codex.
- `titan.owner({ args, input })` calls internal server operations as the owner and returns their structured receipts; `titan.ownerRefused` returns a refusal's `code` and `error`. `titan.as({ session }).run` and `.refused` call them with the identity Othrys gave that agent.
- `titan.chat({ text })` is the owner writing in Titan's chat; it resolves with Titan's session once Titan heard it. `titan.agent({ cwd })` waits for the worker Othrys started in a folder.
- `titan.page()` opens the owner's page socket; `page.send({ name, args })` sends a command as the page does and resolves with its receipt or error.
- Check persistence by restarting and reading through the CLI or page. Page assertions read `othrys.home()` or `openHomePage` through the real home socket.
- `othrys.restart({ whileStopped, restored })` stops the server and starts it again on the same home and port. It closes the home in between, so the new server reads everything from disk as after a real restart, and it first deletes the Titans of tests that passed: a start opens every Titan in the home. To delete a folder under the home, use `removeScratch` from `setup/scratch.ts`. It refuses a path outside the test's scratch folder, and lint refuses the raw call. The server reports ready before it restores a Titan other than the default, so pass that Titan as `restored` to wait for its restore before reading what the restore settles, such as a cut worker's activity or a transcript written while the server was stopped. A `worker.log` line written while stopped can still show after the restore, so wait for it with `until`.

Rules:

- Assert what a user can observe: CLI output and refusals, the page's receipts and rows, what an agent received, saved events. Never source text, private helpers or snapshots.
- Check the refusal's `code`, and at most one fact of its text; never a whole English sentence.
- Wait with `until` on an observable condition. No fixed sleeps and no retries: a test that fails now and then is a bug.
- Use the IDs a command returned. Expected values are written out, not computed.
- Edge cases of tricky logic go in the same area file, calling the function directly only when the server cannot reach the case cheaply.
- No duplicate, cosmetic or snapshot tests, and none that break on a rename that keeps behaviour. A new case that fits an existing test becomes assertions in it, and a flow that differs only in its input runs once with an assertion per input.
- Share one server per file unless a test needs to control the server's lifecycle or isolate state shared across the home.
- A browser check in `browser/` earns its place only for what needs a real page, such as rendering or scrolling, and guards one behaviour. It waits on real state: the page's rows, its socket frames or a number of painted frames, never a timer.
- A wait on one of the server's intervals shortens that interval through the server's option (`followDelay`, `queueDelay`, `stopGrace`), never by raising the wait's bound.
- Nothing outside the test's scratch folders: never a real home, agent, terminal or GitHub.
- A test that pins a known bug is wrong; skip it with a note naming the task that fixes the bug. `tests/hooks.test.ts` holds one such skipped case.
- A hook, or any command a harness waits on, is judged by its outcome (it ended by itself, exit code, output), never by a wall-clock bound.

ESLint enforces what it can see on the lines a branch adds or changes in test files against `origin/main`; untracked and new files count as changed throughout, and untouched lines of older tests stay as they are. It rejects the real clock (`Date.now()`, `performance.now()`, `new Date()` without a value), sleeps (`setTimeout`, `setInterval`, `waitForTimeout`), fake timers set up in a test instead of through `useFakeClock` from `tests/setup/clock.ts`, `vi.mock` of Othrys's own modules, and raised time limits (a test's or hook's timeout, `timeoutMs` on `until`, `timeout` on `expect.poll`, `vi.waitFor` or a Playwright wait). Each message says what to do instead. Lint cannot see shared state between tests, order, randomness, the network, waiting on a side effect instead of the recorded outcome, `vi.spyOn` on Othrys code, or reading internals or the newest instance of something: the review's test audit covers those.

## The fakes

`setup/agents.ts` replays one real recorded turn of Claude Code (through the Agent SDK) and Codex (its app-server) from `setup/fixtures/agents/`, so Othrys's provider code runs over what the agents really send. `othrys.claude.plan({ titan, text, reply, partial, hold })` shapes the next turn whose prompt ends with `text` (or the one `match` accepts): its reply, a streamed prefix and whether it waits for `release()`. `othrys.codex.plan` also takes `refuse`, which makes the app-server answer that turn's start with an error, so Othrys sees the agent refuse the message. `compactTo` compacts a turn to that many tokens: a Claude turn planned with `compacting` finishes the compaction at once and ends as `/compact` does once released; without `compacting`, it automatically compacts and then replies, and a Codex turn compacts just before it ends. A Claude plan's `window` is the context window Claude Code reports from that turn on, as after a model switch. A Claude plan's `folds` takes each message sent while that turn runs into the turn at once and records it as Claude Code does: a `queued_command` attachment and an `absorbed_mid_turn` queue removal, with no user line. `othrys.claude.context` and `othrys.codex.context` hold the context the recorded turn reports. `othrys.claude.models.list` is the model list Claude Code reports, and setting `othrys.claude.models.failure` makes every model list read fail with that message until it is cleared. A held Claude turn also ends when Othrys stops it. Before a fake Claude turn ends on its own it runs Othrys's Stop hooks as Claude Code does; each reason a hook blocks with is kept in the session's `stopReminders`, and a Claude plan's `reminded` runs before the turn tries to stop again. A fake Claude session's `useTool({ tool, input })` invokes a tool as Claude Code does mid-turn, and a Claude plan's `tool` makes the turn call that tool first and keep running it until the turn's release. `setup/transcripts.ts` appends records to a Claude session's transcript, as Claude Code writes them. After upgrading the Agent SDK or Codex, run `pnpm refresh-agent-fixtures` to record a fresh turn of each.

Every test Titan starts with its helper set to `off`, and the test server keeps that off (its `keepHelperOff` option), so only a test that sets a helper sees one; `startOthrys({ keepHelperOff: false })` reads `off` as `auto`, as Othrys does.

`setup/login-clis.ts` puts fake `claude`, `codex` and `pi` commands on the PATH for one test; they answer sign-in checks from a `signed-out` or `ready` file in the login folder. Without a fake, both GitHub tools are missing in tests. `fakeGithubTools` in `setup/github.ts` names both for a test, and `setup/fixtures/gh.mjs` then stands in for `gh api -i`: it takes the answer from the test's fake `gh-axi`, prints it with GitHub's status line and headers, answers 304 to a known `ETag`, logs each read in `rest-calls.jsonl`, and refuses the paths that `refusal.json` (`path`, `status`, `headers`, `message`) names. `setup/fixtures/gh-axi.mjs` stands in for `gh-axi`: set `OTHRYS_GH_AXI` to it and `OTHRYS_FAKE_GITHUB` to a folder holding `<owner>/<repo>/<number>.json` pull requests (`state`, `checks`, `head`, `draft`, `unreadable`, which fails `pr view` and the pull request read as a lost login does, `pushAfterView`, a push that moves the head while a read sees the previous checks, `conflicts`, `reviews` as `{ user, state, at }` and `mergeBehavior`, `merged` or `queued`, `lostAnswer`, a merge whose answer never arrives: the `error` printed instead, or a killed call without one, after merging when `merged`, and held by `merge-gate.json` when `held`, and `queueError`, printed when the merge queue is read). It answers merge requests too and logs every call in `calls.jsonl`. For dating a changelog note it answers the contents and Git Data calls: a pull request's `notes` are the file names in `changelog/next/` at its head, `branch` names its head branch and `headRepo` the fork it lives in, `refUpdateError` is printed when the branch update fails, `mergeCommit` is the commit its merge left on the base, `checksAfterPush` and `statusesAfterPush` become the check runs and commit statuses of the commit pushed to it, and `holdAfterPush` holds the next read of the pull request after that push until the test removes `pull-read-gate.json`. The quota fake reports a login folder holding a file named `exhausted` as out of quota, one holding `signed-out` as signed out (printing its answer and exiting 1, as `quota-axi` does), one holding `unreadable` as a read that fails, and a missing folder as signed out; it appends each plan read to the login's `quota-reads`. `useFakeClock({ dateOnly: true })` fakes only `Date` next to a running server, and its `set` moves that clock. `setup/stall-clock.ts` gives a server its stall clock and waits until one Titan's workers were checked and Titan has heard every alarm, so a test can then say that none came. `setup/upgrade.ts` makes a throwaway Othrys folder with its own origin, whose commits decide whether install or build fails and whose release tags the stable channel follows.

## Android microphone and image paste

On an isolated Android emulator, run `pnpm shell:android`, then `JAVA_HOME=<jdk21> ANDROID_HOME=<sdk> shells/mobile/android/gradlew -p shells/mobile/android :app:connectedDebugAndroidTest`. `MicrophoneTest` grants Android microphone permission and verifies WebView audio recording and the absence of `androidBridge` on the bundled connection page. For the first-use prompt and denial guidance, clear the scratch app’s data, connect to a scratch server, tap the composer mic and test both Deny and Allow.

`ImagePasteTest` checks that the keyboard’s `commitContent` API delivers PNG bytes in a file-only paste event and rejects oversized content. It checks that changing the port disables keyboard image input and that the saved server has no native Capacitor bridge. On Android 8 and later, it checks that keyboard input from a previous document is discarded after reloading the same URL. On Android 9 and later, it also checks that the floating menu attaches clipboard images and removes the added Paste item when the clipboard switches to text. The image provider is packaged only in the test APK. To check the long-press gesture, copy an image to Android’s system clipboard, long-press an empty message box and choose Paste.

## Android host feedback

`NativeSurfaceTest` runs with the same command on Android 8 or later against a scratch server that offers an update. It checks that the host publishes the update offer, download progress and download failure to the page, that a reload clears them while the download continues, that host errors wait behind the dialog or notice showing and then appear in order, that the host ignores stale tokens and actions a surface does not offer, that Back on the server page closes an open task card through its history entry instead of leaving the page, and that Back from a notice returns to the connection page.

## Android launcher icon

Set up [the Android build environment](shells.md#android) and start an isolated emulator running Android 13 or later. From the repository root, run `pnpm shell:android` followed by `shells/mobile/android/gradlew -p shells/mobile/android :app:connectedDebugAndroidTest`. `LauncherIconTest` checks the installed launcher icon for an opaque black background, a visible gold mark within the 66dp safe circle and a matching monochrome silhouette.

## What each file covers

- `access.test.ts`: agent command notices, the page's token, socket, `/api/run` and image files.
- `drafts.test.ts`: draft file persistence, push to a second client, last-edit-wins and clear tombstones, rejected saves, synchronous typing during pending saves and offline reconnect recovery, fake-timer cache/socket debounce, page-hide and visibility flushes, portable draft filenames and server save measurements.
- `browser/drafts.test.ts`: separate phone and laptop contexts share and clear drafts, restore offline edits after reload, log background save failures without an error banner, and retain provisional task drafts through confirmation and reload before confirmation arrives. Chromium and WebKit also keep every typed character visible while a save is held by a deferred promise, then save the newest text after release.
- `browser/connection.test.ts`: saves held past the command timeout are resent on the same socket with no notice or offline badge, a server silent for under a minute is not offline, and a stopped server shows offline and the saving notice for a message sent meanwhile, both clearing once it returns.
- `socket-state.test.ts`: ordered home changes, snapshot fallback, unchanged card identity and exclusion of private steering.
- `chat.test.ts`: Titan's chat, the queue, the server's startup growth report, the routine helper's task lease, Stop, once-only delivery, resuming after a restart, and that Titan's folder holds the shipped skills.
- `hooks.test.ts`: outside sessions reporting through the installed hook, with the server up or down.
- `hook-build.test.ts`: which copies of the hook program and which rules a build carries, and that the copies can run.
- `inscribe.test.ts`: where an inscribe pass's sweep starts, that plain `/compact`, high context usage and agent changes leave inscribe alone, and that `/inscribe-compact` holds later messages and compacts only after its pass succeeds.
- `memory-migration.test.ts`: `pnpm migrate-memory-files` folding the old owner, polis, project and Titan memory logs into Markdown files, and leaving existing files alone.
- `memory.test.ts`: the memory files a Titan turn carries, the one-line note that names a changed file instead of re-sending it, and a worker's start prompt carrying its project memory file and naming `workers.md` without its text, with or without that file.
- `oracle.test.ts`: search, its project and date filters and what it never reads.
- `paging.test.ts`: chat pages and a card's Activity pages.
- `pickers.test.ts`: `models --refresh` asking the harness again and keeping its list when that fails; how suggestion lists rank their matches and mark each matched character once; `files` listing each project's files without ignored ones or nested repositories, and again after they change; a folder listing that names every entry when asked for files; how a typed name narrows that listing and its recent folders before at most eight recent ones show, what a missing folder lists, and when Tab completes from it.
- `projects.test.ts`: task copies, both landing rules, the pull request merge gate and fast-forward branch landing.
- `handoffs.test.ts`: queued worker handoffs, checkout refusals and crash recovery in a separate scratch home.
- `settings.test.ts`: the settings every Titan shares.
- `helper-models.test.ts`: a server that reads the helper setting as Othrys does: `off` hands routine updates to the automatic helper, and a helper's models list runs its first model that can start, skipping one whose login folder is missing.
- `routine-helper.test.ts`: the routine helper rereads its per-Titan turn limit for resumed turns, falls back to 10 minutes when unset, and hands expired batches back to Titan with fake timers.
- `poleis.test.ts`: which accounts a start may use: the folder's polis, worktrees and copies, the most quota to spare, and `--once`; the hook that keeps a session out of another polis's files; and `othrys polis`, which makes and changes a polis and refuses what `settings.json` would refuse.
- `settings-file.test.ts`: `settings.json` as the truth for every setting: hand edits applied and recorded, an invalid edit kept out until fixed, each Titan's own helper and recheck interval, Titan names and projects, dispatch and accounts, the one-time move from older homes, `settings.schema.json` matching the code and refusing an edit at its key, export and restore with its dry run and version line, and `setup check` naming unlinked memory files, columns and GitHub repositories.
- `memory-growth.test.ts`: the startup growth check without a server: silent first baselines, growth past each threshold reported once, the startup budget, files that come and go, and the daily gate.
- `memory-files.test.ts`: the page's memory file list, reads and saves, refused paths outside the memory folder, and an agent's edit on disk reaching the page and the server's memory listeners.
- `native-store.test.ts`: durable receipts, task folder moves, corrupt logs and read-only setup.
- `tasks.test.ts`: the Titan's tasks, dependencies, holds, undo and `apply`.
- `task-cleanup.test.ts`: which packages and builds leave a finished task's folder and what stays, that open, reopened and busy tasks are left alone, and that a cleaned task is cleaned again only after it is finished again.
- `upgrade.test.ts`: `/upgrade` and `titan upgrade`, its channels, the version each upgrade names, its checkout notices, the checks that stop an upgrade before it changes anything, its rollback, Stop and a second Titan's request while it builds, the wait for busy agents and its 15-minute limit, a server killed during the build, its restart and the message to workers whose background jobs it stopped.
- `upgrade-activation.test.ts`: a separate installed server serves the old UI after an upgrade is prepared, then switches server version and served UI together on restart, for both downloaded and locally built versions.
- `upgrade-artifacts.test.ts`: verified CLI/UI archives, missing/login/expiry fallback, untrusted workflows, checksum and commit rejection, public stable assets and CI packaging, run through the upgrade itself without a server.
- `upgrade-check.test.ts`: `check-upgrade`, which the page sends when What's new opens or the app comes back into view: it starts a check only when none started in the last 5 minutes.
- `usage.test.ts`: `usage` as the page and a worker read it: each account with what is left, its plan windows and a signed-out login; opening it again reads no account until `--refresh`; the spend ledger counts each finished turn once across a restart, rebuilds itself from the transcripts, and counts a Claude message repeated across a restart once at its largest; `usage --period week` lists what each Titan spent, split by account; the routine helper's lines total by account and model with cost only where reported, and show as a Routine helper project under their Titan.
- `upgrade-retention.test.ts`: preserves the current and previous runtimes, protects runtimes used by live processes or activated during cleanup, and reclaims older runtimes after their processes exit.
- `upgrade-install.test.ts`: installs the latest release, then runs its installed upgrader to check that it restarts on the tested commit and preserves local files. It needs full git history with tags.
- `changelog.test.ts`: the startup's comparison with the build the home last started, the For agents message it posts once in each Titan's chat, inline or as a pointer, and `othrys changelog` over the build's own changelog with `--since`, `--agents` and `--last-upgrade`.
- `changelog-notes.test.ts`: `pnpm changelog` on a scratch repository: a new note's sections, every problem the check names, the note a pull request must add, `check --fix` formatting and renaming, and a release's order, folding and version.
- `verification.test.ts`: which local commands, CI checks and review instructions a change's paths select, how the test files are shared over CI parts, the check that each ran once and the wait for every part, which edits keep the code fingerprint, the CI Tests step that runs failed tests once more and names the ones that then pass, and the staged build.
- `worker-scope.test.ts`: workers can change other tasks and settings with scope notices, whichever way they were started, and retain their own reporting and read access.
- `workers.test.ts`: starting workers and choosing their account, hiding and unhiding a task from the CLI, replies and refused messages, full-access launches without built-in user-input tools, resumed turns and context readings through compactions and restarts, on Claude and Codex.
- `card-input.test.ts`: sending from a card straight to its worker, interrupting sends and harness or model changes, Stop, retries and restart recovery.
- `ui-metrics.test.ts`: the page's bounded, aggregated performance measurements and Logs Off.
- `send-timings.test.ts`: the grey bubble and waiting badge times the page logs for each send, through the real connection store; `observability.test.ts` checks how `debug performance` reports them.
- `browser/chat-open.test.ts`: the page logs how long an opened Titan chat took to paint its latest reply, on load and on switching Titans.
- `browser/chat.test.ts`: Mod+L places the caret in the composer, and a CSSOM check guards against the compound focus selectors that made WebKit walk the full chat before focusing. Both chats interrupt and deliver sends through either provider, retain sent bubbles through held operations and refused deliveries, retry the same message, render task references as live chips, and keep Stop silent. They open on their latest row and retain the visible rows through older-page loading and Retry. Titan's chat stays at the end after tapping a reply on a phone or clicking one on desktop. Focus mode keeps tool names out of the working line, and a card's status never names one. A copy button reports a failed copy when the browser has no clipboard, and a closed tool row copies its command.
- `browser/chat-scroll.test.ts` samples Titan's chat after animation frames. Replies, status updates and image chips preserve the end or the rows the reader is viewing. Jump to latest and sending from history take the reader to the end. Multiline drafts and attachments preserve the reader's position on desktop, a touch-emulated phone and WebKit at phone width. The two phone-width cases also resize the viewport to simulate opening and closing the keyboard. The composer stays at the bottom and keeps the same editor. Wheel and touch scrolling through older pages check for row movement, skipped rendering and removed messages, with WebKit running the wheel case at phone width. A slow scroll up from the end that wobbles back a pixel now and then leaves the end on its first move, and the chat sets no scroll position of its own until the reader returns. Desktop and touch cover idle and changing Titan status, and WebKit covers changing status.
- `browser/cards.test.ts`: hidden and aged-out cards have no board list or restore control and CLI unhide returns a card, every project row and card stays mounted while the rows scroll at desktop and phone widths with nothing scrolling sideways, project requests open and reveal their row, Activity loads and retains all update rows and receives live changes, an open card floats beside the chat at the height of the rows after a viewport resize, starting its worker keeps one stored card and the same DOM node, the border between the chat and the rows drags both ways by its visible grip, stops where a card still fits, keeps its width through a reload, gives way in a narrower window and returns to the default on a double click, and a hint on a button inside an open card stays while the pointer moves across the button.
- `browser/comments.test.ts`: in Chromium and WebKit, the selection bar handles touch and the pill handles mouse input at desktop and phone widths. The touch bar keeps the passage when the selection drops until a tap lands elsewhere. Opening a comment focuses its editor and places the caret inside. Chromium also checks that adding and removing comments leaves the stylesheets unchanged, and removing one clears its highlight while preserving the remaining quote.
- `browser/composer.test.ts`: each chat's composer shows the focus shortcut with the platform's label until it has focus or typed text, keeps it beside chips alone, keeps it in a narrow window and shows none on a touch screen. The caret is drawn right after the last letter typed past chips, wide and at phone size. Arrows, Shift+arrows, Backspace, Delete and a chip's × treat each chip as one unit, and an @ or / right after a chip opens its picker. The message keeps every chip's Markdown through copy, paste, cut, Undo, Redo and new lines; Undo reselects a cut, closes the @ picker, takes back a whole uploaded image, and takes back only a mention added from the menu even after an edit the browser announced but never made; a word still in composition enables Send. In Chromium and WebKit, wide and at phone size, Enter starts a new line on a touch screen and only Send sends, while a physical keyboard sends on Enter and starts a new line on Shift+Enter. Mention and skill lists open upward from the composer top in Chromium and WebKit, on desktop and touch screens, including the fixed-origin offset captured with the iPhone keyboard open; plain text opens no picker, and a tap or click still picks.
- `browser/input.test.ts`: in Chromium and WebKit, at desktop and phone widths, the empty composer starts at one line and grows with typing. On touch screens, a long draft scrolls inside the expanded editor while Send remains in view, and the draft still scrolls after shrinking.
- `browser/nav.test.ts`: hiding the nav is kept per layout and comes back from the chip, the top edge and the shortcut; a Titan's segment opens its menu from a right click, the context-menu key and Shift+F10, with its projects, live waiting counts, keyboard movement and project drag; below the 900px switch point the phone header opens Settings and the nav sheet and a task opens full screen with Summary, Chat and Activity, while at 900px the wide bar and inline tasks stay; on a touch screen a card's ⋯ opens its actions. Chromium and WebKit phone navigation guard against modal inertness and opening animations, check 44px targets and dismissal, and switch to mounted, cached chats while socket responses are held without focusing an editor.
- `browser/pickers.test.ts`: `@` matches every typed word ignoring case, accents and spaces, offers other Titans, renders only the rows in reach and reaches the last by arrowing, and keeps its rows through unrelated changes; `/` matches commands only; the model step shows its list at once when reopened, Reload changes only the rows that changed and keeps the list when it fails, and the step's trigger hint is an Othrys tooltip that a click hides; `@` offers project files, a typed path shows its folder's contents filtered as the name is typed without asking the server again, and the rows shown stay while the next folder loads instead of the parent folder's whole contents.
- `browser/memory.test.ts`: on a phone, Memory opens from the nav sheet, follows a file's edits on disk until the owner types, then keeps the owner's text, names the change on disk and saves the owner's text.
- `browser/floating-cards.test.ts`: a clicked card floats at the right, clear of the chat, as a non-modal window with focus inside, and Escape closes it back to its row card with a `page.flow` for each; at 1900 px two cards float and one more closes the card open the longest but not the one typed in, and a laptop width keeps one; widening the chat closes the cards that no longer fit; a card closed because one more opened keeps its unsent text in its draft; Escape closes the last used card, not the last opened; a row's New task stays in reach while a card floats over the row; on a phone Back closes the open card and stays on the Titan's page, one Back closes a card that replaced another, and a card closed by its Close button gives its history entry back; an open card floats on while its row is folded and stays one card when the row opens.
- `browser/project-rows.test.ts`: a closed project row is one line with only its counts and opens and closes from its header by a click and by Enter with focus kept, and by Space on Ideas; a card alone in its line is as wide as the cards of a full line and opening a card moves none of them; the buttons of a hovered card cover neither its first line nor its row's buttons; an open row without cards takes only its header; an Ideas card dragged onto a closed project row moves into that project while a project card dragged there stays; dragging a row reorders the rows and survives a reload, Ideas stays first, and the keyboard reorders from the row's header with Space and the arrows, with focus kept and the row neither opened nor closed; on a touch phone a long press on a row's header drags it and saves the order, a quick swipe over a header scrolls the rows and moves nothing, and a tap opens and closes the row.
- `browser/poleis-bar.test.ts`: the top bar shows one badge per polis with its Titans and waiting counts and marks the open one; at 1280px eight poleis fold instead of scrolling and on a phone the open Titan opens the nav sheet; a 900px window that hides the open polis's other Titans reaches them through the nav sheet; the stop in the open Titan's segment asks first and its play resumes; the + makes a Titan in the polis picked from the list; and New polis suggests a free city, icon and color and saves through `othrys polis`; a Titan's menu renames it and changes its icon in place, and a long press opens it on a phone; Titans drag inside their polis with the mouse and the keyboard but never into another; and a polis opens the Titan last used there.
- `browser/phone.test.ts`: in Chromium and WebKit on a touch phone, the chat fills the screen under the top bar, nothing scrolls sideways, and the nav sheet opens each project's row on the rows screen even when it was closed. A card shows its agent beside the actions button, in its row and open, and a long task name in a message wraps like the text around it. In WebKit at 320, 375 and 390px, the working bar stays on one line: the status label stays whole, the action ends at its task with the verb uncut, the queued updates show as a count while screen readers still hear them in words, and a long tool name is cut short. A wide screen shows the whole action and no count. At 320px an error, a notice and the connection status stay inside the screen on the chat and the rows, with 44px dismiss buttons.
- `browser/settings.test.ts`: searching for “release tag” finds Upgrade channel. Switching channels saves the shared setting. The Changed filter shows the row on Canary and hides it when Stable is restored. The Settings shortcut opens Settings from the focused composer and closes it back to the chat with the typed draft, and the gear's tooltip names it. After Settings and Memory close, the workspace keeps its cards, scroll position and unsaved new-task form, and every opening and closing is logged. Settings opened over a floating card can be used, and the card comes back with its unsent text.
- `browser/settings-titans.test.ts`: Settings keeps its own address through a reload, marks no Titan open, takes old Titan addresses and closes back to the Titan it was opened from. A Titan's row changes only that Titan's settings. Removing a Titan asks first with focus on Cancel, names the card whose work has not landed and opens it, and stays in Settings.
- `browser/settings-last-titan.test.ts` and `titan-last.test.ts`: removing the last Titan, from the page over its own connection or from the CLI, leaves a fresh one with its polis and agent that answers after a restart and keeps the polis and its memory file, and removing every Titan at once still leaves one.
- `browser/status.test.ts`: Independent first-send flows for Titan and a task without an attached worker show Starting… on the first animation frame after Send, Thinking at turn start, Working through tools, and no chat status once the turn ends while the pill says Idle. The worker pill and chat agree on each sampled frame. A refused first start shows its server error; later in-place turns follow live lifecycle facts. Refused turns show their error, later turns clear stale failures, outside delivery errors replace pending badges, and Oracle preserves status on tasks with a retention deadline.

- `browser/images.test.ts`: Chrome and WebKit at desktop and touch phone widths open landscape, portrait and small images fitted in the same popover-backed dialog size, trap Tab and programmatic focus, dismiss the backdrop, work inside a floating task card, keep image rendering contained and asynchronous, zoom and pan with a mouse, touch double-tap, and wheel, and close through Escape, Back and Close. Chrome also exercises native two-finger pinch and touch pan; desktop WebKit exercises Safari gesture events.
