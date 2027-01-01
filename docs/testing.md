# Tests

The suite runs on [Vitest](https://vitest.dev). Most of it drives a real Othrys server the way its users do: the owner and the agents through the built `othrys`, the page through its resumed WebSocket. The browser checks open the real page in Chrome or in Playwright's Chromium and WebKit. Touch emulation covers pointer events and media queries. It does not show the native iOS selection menu or handles.

```text
tests/
├── <feature>/                    a feature's tests, under the name it has in apps/server/
│   ├── <name>.test.ts            its integration tests and its tricky edge cases
│   └── <name>.browser.test.ts    targeted checks in isolated headless browsers
└── setup/                        the shared setup: scratch files, the server, fake agents, fixtures
```

## Running

The targeted browser checks require an installed Chrome and Playwright's Chromium and WebKit (`pnpm exec playwright-core install chromium webkit`); they launch their own headless session with a scratch profile and never attach to an existing browser. They use the pinned `playwright-core` development dependency.

Run:

```sh
pnpm test                                               # builds, then runs everything
pnpm exec vitest run tests/chat/chat.test.ts            # one file, after a build
pnpm exec vitest run --project integration              # the integration suite
pnpm exec vitest run --project browser                  # targeted browser checks
pnpm exec vitest run tests/tasks/status.browser.test.ts # shared status across the page and CLI
pnpm exec vitest run -t "outside hooks"                 # tests whose name matches
```

The tests run the built CLI and serve the built page, so run `pnpm run build` after changing code under `apps/server/` or `apps/web/` before a focused run. CI builds first.

Set `OTHRYS_KEEP_TEST_FILES=<folder>` to copy each run's scratch files there, without builds and `node_modules`, before they are deleted; CI does this and uploads the folder when a run fails.

Each test file runs in its own process with a scratch `HOME` and `OTHRYS_HOME`, native files, a `PATH` whose `claude`, `codex`, `gh`, `gh-axi`, `paseo`, `firstmate`, `herdr`, `tmux`, `quota-axi`, `launchctl`, `osascript`, `systemctl` and `brew` fail loudly, none of the calling shell's identity or settings, and a 1 GB heap for every Node process it starts. Integration files run on half the cores, longest first, leaving CPU and memory for their child processes. Browser checks run afterward on a quarter of the cores. The tests in each file run in a random order: the run prints its seed, and `--sequence.seed=<seed>` repeats that order. Most files share their server between tests, so each test sets up what it needs and must pass alone and in any order.

`projects.test.ts` starts a fresh server and home per test so later cases start with an empty copy pool and no earlier workers or pull request followers. The reservation race uses real repositories and worktrees. Its Git shim pauses the first matching status check until the test closes the socket, and sends other commands straight to Git.

## Which tests a pull request runs

On a pull request, CI runs only the test files for what the pull request changes; every push to `main` runs them all, and canary follows only a `main` commit whose full run passed. The first line of every test file says which folders or files it runs for:

```ts
// Runs for: apps/server/tasks, apps/web/src/tasks
```

A changed path belongs to the longest path that a test file or `tests/scope.json` names, and runs the test files that name it. So a more exact path, such as `apps/server/cli/version.ts`, replaces its folder. A changed test file always runs. `tests/scope.json` holds only the rules no single test can state:

- `always` lists the basics every run checks: the server starts, a Titan opens, a message gets its reply, a card is created and starts its worker, and an upgrade restarts onto its build.
- `everything` lists shared code, where a change runs every test file.
- `browser` lists the parts of the page where a change runs every browser test, beside the tests that name it.
- `nothing` lists paths that need no tests.

When in doubt the run takes everything: a changed path that nothing names, such as a new feature folder without a test, build, lint and package files or `tests/scope.json` itself, runs every test file. Markdown outside `skills/` chooses no tests of its own.

`scripts/ci/test-scope.ts` makes the choice, and the Test scope job's summary lists each chosen file with the change that chose it. `pnpm run lint` and CI's lint step run `node scripts/ci/test-scope.ts --check`, which fails when a test file does not start with its line, or when a line or `tests/scope.json` names something that is gone.

## Test parts

CI shares the test files over parts, one GitHub machine each, so that every part takes about the same time. `Lint, build and part 1` also runs lint and the unused-code check; the others are the `Tests part` jobs. Each part gives its machine back as soon as its own work ends. `Lint, build and tests` is a small job that starts after all of them, so its check appears only then. It fails unless the scope job and each part passed, and checks from their reports that every chosen file ran in exactly one part. Its summary lists each part's file count, test count and minutes. A failing part turns red at once while the others finish.

`scripts/ci/test-parts.ts` plans one part per 6 minutes of tests, so a small choice stays on one machine. The times come from `tests/durations.json`, in seconds per file; a file missing there counts as average. A stale list only makes the parts uneven. When they drift apart, refresh it from a full green run on `main`:

```sh
gh run download <run-id> --pattern 'test-report-*' --dir <empty folder>
node scripts/ci/test-parts.ts durations <that folder>
```

A part that passed counts for later runs of the same pull request, even when its run was cancelled, as long as the code and the plan are the same. `scripts/ci/code-fingerprint.ts` compares the TypeScript files a pull request changes through the TypeScript parser, so comments and spacing outside JSX text do not matter, and neither does Markdown outside `skills/`, which chooses no tests. Comments that hold `@` or `#`, which tools may act on, count as code, and so do other file types and any file that does not parse, by their exact text. Lint, types, unused code and the build still run.

## Quick run on GitHub

To see a mistake before the full run ends, push your branch and name the test files to run, or check only the types:

```sh
pnpm test:quick tests/chat/chat.test.ts tests/tasks/cards.browser.test.ts
pnpm test:quick --types
pnpm test:quick --mac tests/repository/guarded-runners.test.ts
```

It starts the `Quick tests` workflow for the pushed commit, waits for it and prints the log of a failure. With test files it checks the types beside the build, and a type error ends the run before the tests. With `--types` it installs no browsers and builds nothing. It skips lint and the approval, never retries a failed test, and a new quick run replaces the branch's older one. It never counts as the green check: only `Lint, build and tests` does. Starting it needs write access to the repository and a branch that has `.github/workflows/quick-tests.yml`, so take in `main` once on an older branch.

Linux is the default. Prefix `--mac` to run on GitHub's `macos-15-intel` machine, including the real `sandbox-exec` checks for guarded runner trials. The macOS job installs its browsers directly through Playwright; Ubuntu uses the shared apt-cache action. Both build the pushed commit, require the hook program and use the same test command.

## Computer use on a real Mac

The tests in `tests/computer/` use a stand-in for the driver, which knows only what somebody taught it. `tests/computer/real-driver/` runs Othrys with the real driver, Chrome, Edge and Safari on a throwaway GitHub Mac. It checks that an agent works in a window of its own behind the others, hears nothing of the person's windows and bookmarks, still sees its page when others cover it, and gets the browser profile it names. Start it by hand for the pushed branch, before a change of the driver's version and after a change of how Othrys reaches windows:

```sh
gh workflow run real-driver.yml --ref <branch>
```

It is no check of a pull request, and nothing waits for it. The run keeps what the agents heard and saw for five days. Safari draws no text on these Macs, so its pictures show an empty page while the list of controls is right. When GitHub has no Mac free or the Mac does not give the driver its two permissions, the run says so: start it again. `pnpm test:real-driver` is what the workflow runs, and it refuses to start on any other computer, since it drives windows and quits browsers.

## Tests that pass only when run again

In CI, each part's Tests step runs its failed tests once more with Vitest's `--lastFailed`, in a fresh process with its own scratch home and server. A test that fails again fails the job; unhandled errors and failures without a reported failed test or file also fail it. `scripts/ci/name-retried-tests.ts` names each test that failed and then passed, with its file and first error, as a warning on the check and under "Passed only when run again" in the job summary. Local runs never retry.

Hypnos and schedules depend on time, so their tests (`tests/hypnos/`, `tests/schedules/` and `tests/titan/notices.test.ts`) get no second chance: a failure in their first run keeps the job red, also when the retry passes. The retry still runs, to show whether the failure is steady.

A green run with such a warning still needs follow-up. The PR's worker names each one, with its file, first error and the run link, in its ready-to-merge report, and Titan has it fixed in its own PR. A real bug in the app gets fixed; a test that fails only from timing while the app works gets deleted.

## Writing a test

Every change to behaviour adds or updates the tests for it; documentation-only and behaviour-preserving changes need none. A bug fix starts with a test that reproduces the bug. Before the PR is ready, revert the behaviour change in a throwaway copy, run each new test of that behaviour and see it fail; the PR's Validation names the test and what failed.

Add to the file that covers it, or start a new one in the feature's folder, such as `tests/chat/<name>.test.ts`. A test that is about no feature goes to `desktop/`, `mobile/` or `repository/` (CI, lint and releases). `setup/` never holds a test: what covers `apps/server/setup/` goes to the feature it sets up. Its first line names [the folders it runs for](#which-tests-a-pull-request-runs). A second line, `// Holds: …`, can say what the file covers; keep it true when you change the tests. A shared server starts in `beforeAll`:

```ts
// Runs for: apps/server/workers, apps/web/src/tasks
// Holds: how a reply reaches the worker.
import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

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
- Edge cases of tricky logic go in the same file, calling the function directly only when the server cannot reach the case cheaply.
- No duplicate, cosmetic or snapshot tests, and none that break on a rename that keeps behaviour. A new case that fits an existing test becomes assertions in it, and a flow that differs only in its input runs once with an assertion per input.
- Share one server per file unless a test needs to control the server's lifecycle or isolate state shared across the home.
- A browser check (`*.browser.test.ts`) earns its place only for what needs a real page, such as rendering or scrolling, and guards one behaviour. It waits on real state: the page's rows, its socket frames or a number of painted frames, never a timer.
- A page draws every Titan of its server, and starting or ending Away wakes them all. A browser file that makes a Titan per test therefore restarts before each test (`beforeEach(() => app.restart())`), which deletes the Titans of the tests that passed. Without it a test gets slower with each one that ran before it, until it times out in some random orders.
- Wait until the page shows its controls before pressing a shortcut. Playwright waits for a button it presses, but a key goes to whatever is there, also to a page that is not listening yet.
- Press something inside a frame, such as a drawing, with `pressInFrame` from `tests/setup/browser/page.ts`. For a moment after the frame loads or moves, Chrome gives the press to the page outside and it is lost without an error. When the step before changes the layout, wait for that change first.
- A wait on one of the server's intervals shortens that interval through the server's option (`followDelay`, `queueDelay`, `stopGrace`), never by raising the wait's bound.
- Nothing outside the test's scratch folders: never a real home, agent, terminal or GitHub.
- A test that pins a known bug is wrong; skip it with a note naming the task that fixes the bug. `tests/hooks/hooks.test.ts` holds one such skipped case.
- A hook, or any command a harness waits on, is judged by its outcome (it ended by itself, exit code, output), never by a wall-clock bound.

ESLint enforces what it can see on the lines a branch adds or changes in test files against `origin/main`; untracked and new files count as changed throughout, and untouched lines of older tests stay as they are, also when their file moves. It rejects the real clock (`Date.now()`, `performance.now()`, `new Date()` without a value), sleeps (`setTimeout`, `setInterval`, `waitForTimeout`), fake timers set up in a test instead of through `useFakeClock` from `tests/setup/clock.ts`, `vi.mock` of Othrys's own modules, and raised time limits (a test's or hook's timeout, `timeoutMs` on `until`, `timeout` on `expect.poll`, `vi.waitFor` or a Playwright wait). Each message says what to do instead. Lint cannot see shared state between tests, order, randomness, the network, waiting on a side effect instead of the recorded outcome, `vi.spyOn` on Othrys code, or reading internals or the newest instance of something: the review's test audit covers those.

## The fakes

`setup/agents.ts` replays one real recorded turn of Claude Code (through the Agent SDK) and Codex (its app-server) from `setup/fixtures/agents/`, so Othrys's provider code runs over what the agents really send. `othrys.claude.plan({ titan, text, reply, partial, hold })` shapes the next turn whose prompt ends with `text` (or the one `match` accepts): its reply, a streamed prefix and whether it waits for `release()`. `othrys.codex.plan` also takes `refuse`, which makes the app-server answer that turn's start with an error, so Othrys sees the agent refuse the message. `compactTo` compacts a turn to that many tokens: a Claude turn planned with `compacting` finishes the compaction at once and ends as `/compact` does once released; without `compacting`, it automatically compacts and then replies, and a Codex turn compacts just before it ends. A Claude plan's `window` is the context window Claude Code reports from that turn on, as after a model switch. A Claude plan's `folds` takes each message sent while that turn runs into the turn at once and records it as Claude Code does: a `queued_command` attachment and an `absorbed_mid_turn` queue removal, with no user line. `othrys.claude.context` and `othrys.codex.context` hold the context the recorded turn reports. `othrys.claude.models.list` is the model list Claude Code reports, and setting `othrys.claude.models.failure` makes every model list read fail with that message until it is cleared. A held Claude turn also ends when Othrys stops it. Before a fake Claude turn ends on its own it runs Othrys's Stop hooks as Claude Code does; each reason a hook blocks with is kept in the session's `stopReminders`, and a Claude plan's `reminded` runs before the turn tries to stop again. A fake Claude session's `useTool({ tool, input })` invokes a tool as Claude Code does mid-turn, and a Claude plan's `tool` makes the turn call that tool first and keep running it until the turn's release. `setup/transcripts.ts` appends records to a Claude session's transcript, as Claude Code writes them. After upgrading the Agent SDK or Codex, run `pnpm refresh-agent-fixtures` to record a fresh turn of each.

These fakes live in the test's own process, where a runner cannot start them, so the test server runs its agents there whatever `settings.json` says. `startWithRunnerAgents` in `setup/runner-agents.ts` starts a server that follows the setting instead, with `setup/fixtures/codex-agent.mjs` as an agent in a real process.

Every test Titan starts with its helper set to `off`, and the test server keeps that off (its `keepHelperOff` option), so only a test that sets a helper sees one; `startOthrys({ keepHelperOff: false })` reads `off` as `auto`, as Othrys does.

`setup/login-clis.ts` puts fake `claude`, `codex` and `pi` commands on the PATH for one test; they answer sign-in checks from a `signed-out` or `ready` file in the login folder. Without a fake, `gh` is missing in tests. `fakeGithubTools` in `setup/github.ts` puts `setup/fixtures/gh.mjs` in its place: it takes the answer from the script the test names, prints it with GitHub's status line and headers, answers 304 to a known `ETag`, logs each read in `rest-calls.jsonl`, and refuses the paths that `refusal.json` (`path`, `status`, `headers`, `message`) names. `setup/fixtures/gh-answers.mjs` holds the answers of most tests: set `OTHRYS_FAKE_GITHUB` to a folder holding `<owner>/<repo>/<number>.json` pull requests (`state`, `checks`, `head`, `draft`, `unreadable`, which fails the pull request read as a lost login does, `pushAfterView`, a push that moves the head while a read sees the previous checks, `conflicts`, `reviews` as `{ user, state, at }` and `mergeBehavior`, `merged` or `queued`, `lostAnswer`, a merge whose answer never arrives: the `error` printed instead, or a killed call without one, after merging when `merged`, and held by `merge-gate.json` when `held`, and `queueError`, printed when the merge queue is read). It answers merge requests too and logs every call in `calls.jsonl`. `branch` names a pull request's head branch and `mergeCommit` is the commit its merge left on the base. The quota fake reports a login folder holding a file named `exhausted` as out of quota, one holding `signed-out` as signed out (printing its answer and exiting 1, as `quota-axi` does), one holding `unreadable` as a read that fails, and a missing folder as signed out; it appends each plan read to the login's `quota-reads`. `useFakeClock({ dateOnly: true })` fakes only `Date` next to a running server, and its `set` moves that clock. `freezePageDate({ page, at })` does the same in a page, whose timers keep running; call it again to move the date. `setup/stall-clock.ts` gives a server its stall clock and waits until one Titan's workers were checked and Titan has heard every alarm, so a test can then say that none came. `setup/upgrade.ts` makes a throwaway Othrys folder with its own origin, whose commits decide whether install or build fails and whose release tags the stable channel follows.

## Android microphone and image paste

On an isolated Android emulator, run `pnpm shell:android`, then `JAVA_HOME=<jdk21> ANDROID_HOME=<sdk> apps/mobile/android/gradlew -p apps/mobile/android :app:connectedDebugAndroidTest`. `MicrophoneTest` grants Android microphone permission and verifies WebView audio recording and the absence of `androidBridge` on the bundled connection page. For the first-use prompt and denial guidance, clear the scratch app’s data, connect to a scratch server, tap the composer mic and test both Deny and Allow.

`ImagePasteTest` checks that the keyboard’s `commitContent` API delivers PNG bytes in a file-only paste event and rejects oversized content. It checks that changing the port disables keyboard image input and that the saved server has no native Capacitor bridge. On Android 8 and later, it checks that keyboard input from a previous document is discarded after reloading the same URL. On Android 9 and later, it also checks that the floating menu attaches clipboard images and removes the added Paste item when the clipboard switches to text. The image provider is packaged only in the test APK. To check the long-press gesture, copy an image to Android’s system clipboard, long-press an empty message box and choose Paste.

## Android host feedback

`NativeSurfaceTest` runs with the same command on Android 8 or later against a scratch server that offers an update. It checks that the host publishes the update offer, download progress and download failure to the page, that a reload clears them while the download continues, that host errors wait behind the dialog or notice showing and then appear in order, that the host ignores stale tokens and actions a surface does not offer, that Back on the server page closes an open task card through its history entry instead of leaving the page, and that Back from a notice returns to the connection page.

## Android launcher icon

Set up [the Android build environment](shells.md#android) and start an isolated emulator running Android 13 or later. From the repository root, run `pnpm shell:android` followed by `apps/mobile/android/gradlew -p apps/mobile/android :app:connectedDebugAndroidTest`. `LauncherIconTest` checks the installed launcher icon for an opaque black background, a visible gold mark within the 66dp safe circle and a matching monochrome silhouette.

## Android WebView compatibility

`WebViewCompatibilityTest` launches the actual app with the installed WebView provider. On WebView 83 it checks the readable update screen and intercepts the Play Store intent so no store or network opens; on supported providers such as 133 it checks the ordinary connection page and absence of the update message. Both paths check that no native bridge reaches the page. Build both APKs on GitHub (`pnpm shell:android --tests`), then run only this test on an isolated homelab laptop emulator with the downloaded APKs. Never run the emulator on the Mac. The same test against an APK without the guard must fail on the old provider.

The required `Guarded runner trial on macOS` job runs the guarded-copy, runner and HTTP socket specifications on a GitHub Mac for changes to these paths. It uses synthetic homes and the recorded stand-in protocol, exercises the real macOS sandbox through restart, and verifies that a deliberately ineffective network guard refuses startup when a newly created outside listener is reachable. Its scope examples retain the real file lists from docs-only PR #1388 and source PR #1369. It is separate from a manual `test:quick --mac` result and must pass alongside the full Linux check.
