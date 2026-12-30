// Runs for: apps/web/src/shared, apps/web/src/notifications, apps/server/notifications, scripts/eslint
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ESLint } from 'eslint'
import { expect, test } from 'vitest'

test(
  'external Node and React handlers keep positional signatures, including shared chips',
  async () => {
    const eslint = new ESLint()
    const cases = [
      {
        source: "import fs from 'node:fs'; fs.watch = ((...args: unknown[]) => Reflect.apply(original, fs, args)) as typeof fs.watch",
        errors: 0,
      },
      {
        source: "import * as filesystem from 'node:fs'; filesystem.watch = (...args: unknown[]) => Reflect.apply(original, filesystem, args)",
        errors: 0,
      },
      {
        source: 'function ordinary(path, listener) { return listener(path) }',
        errors: 1,
      },
      {
        source: 'const fs = {}; fs.watch = (...args) => original(...args)',
        errors: 1,
      },
      {
        source: "import fs from 'node:fs'; fs.readFile = (...args) => original(...args)",
        errors: 1,
      },
      {
        source: 'cloneElement(child, { onFocus: event => child.props.onFocus?.(event) })',
        errors: 0,
      },
      {
        source: 'cloneElement(child, { format: (value, unit) => value + unit })',
        errors: 1,
      },
      {
        source: 'const props = { onFocus: event => event.target }',
        errors: 1,
      },
      {
        source: 'const choice = <Chip onMouseDown={event => event.preventDefault()} />',
        errors: 0,
      },
    ]

    for (const {
      source,
      errors,
    } of cases) {
      const results = await eslint.lintText(
        source,
        { filePath: 'tests/signature-policy.tsx' },
      )
      expect(results.map(result => result.fatalErrorCount)).toEqual([0])
      const rejected = results.flatMap(result => result.messages)
        .filter(message => message.ruleId === 'othrys/object-params')
      expect(rejected).toHaveLength(errors)
    }
  },
)

test(
  'UI rejects native hints, form validation, selects, pickers and native UI imports',
  async () => {
    const eslint = new ESLint()
    const rejectedSources = [
      'const button = <button title="Hint">Open</button>',
      'const form = <form><input required /></form>',
      'const form = <form noValidate={false}><input required /></form>',
      'const form = <form noValidate {...props} />',
      'const picker = <select><option>One</option></select>',
      'const picker = <input type="date" />',
      'const picker = <input type="DATE" />',
      'const picker = <input type={`time`} />',
      'const picker = <input type="color" />',
      'const picker = <NativeInput type={"date"} />',
      'const picker = <Input type="date" />',
      'import { Dialog } from "@capacitor/dialog"',
      'import { Toast } from "@capacitor/toast"',
      'import { ActionSheet } from "@capacitor/action-sheet"',
      'import { dialog } from "electron"',
      'import electron = require("electron")',
      'const loadDialog = () => import("@capacitor/dialog")',
      'export { dialog } from "electron"',
    ]
    const cases = [
      ...rejectedSources.map(source => ({
        source,
        errors: 1,
      })),
      {
        source: 'const form = <form {...props} noValidate><Dialog title="Update"><Button>Update</Button></Dialog></form>',
        errors: 0,
      },
    ]

    for (const {
      source,
      errors,
    } of cases) {
      const results = await eslint.lintText(
        source,
        { filePath: 'apps/web/src/shell/policy.tsx' },
      )
      expect(results.map(result => result.fatalErrorCount)).toEqual([0])
      const rejected = results.flatMap(result => result.messages)
        .filter(message => message.ruleId === 'othrys/native-ui')
      expect(
        rejected,
        source,
      ).toHaveLength(errors)
    }
  },
)

test(
  'the server calls GitHub only through its one entry point',
  async () => {
    const eslint = new ESLint()
    const cases = [
      {
        source: "runFile({ command: 'gh', args: [], options: {} })",
        errors: 1,
      },
      {
        source: "execFileSync('gh-axi', ['pr', 'view'])",
        errors: 1,
      },
      {
        source: "githubApi({ args: ['/repos/o/shop'] })",
        errors: 0,
      },
    ]

    for (const {
      source,
      errors,
    } of cases) {
      const results = await eslint.lintText(
        source,
        { filePath: 'apps/server/tasks/delivery/policy.ts' },
      )
      const rejected = results.flatMap(result => result.messages)
        .filter(message => message.ruleId === 'no-restricted-syntax')
      expect(
        rejected,
        source,
      ).toHaveLength(errors)
    }
  },
)

test(
  'the event loop is measured only with the sampler that keeps its place over a reset',
  async () => {
    const results = await new ESLint().lintText(
      "import { monitorEventLoopDelay } from 'node:perf_hooks'\nmonitorEventLoopDelay()",
      { filePath: 'apps/server/diagnostics/process-line.ts' },
    )

    expect(results.flatMap(result => result.messages)
      .filter(message => message.ruleId === 'no-restricted-syntax')).toHaveLength(1)
  },
)

test(
  'the server confirms a write on the disk only through flushFile',
  async () => {
    const eslint = new ESLint()
    const source = "import { fsyncSync, fdatasyncSync } from 'node:fs'\nfsyncSync(1)\nfdatasyncSync(1)"
    const cases = [
      {
        filePath: 'apps/server/tasks/policy.ts',
        errors: 2,
      },
      {
        filePath: 'apps/server/chat/log-read.ts',
        errors: 2,
      },
      {
        filePath: 'apps/server/store/flush.ts',
        errors: 0,
      },
    ]

    for (const {
      filePath,
      errors,
    } of cases) {
      const results = await eslint.lintText(
        source,
        { filePath },
      )
      const rejected = results.flatMap(result => result.messages)
        .filter(message => message.ruleId === 'no-restricted-syntax')
      expect(
        rejected,
        filePath,
      ).toHaveLength(errors)
    }
  },
)

test(
  'UI matches a modifier with a shortcut key only in the shortcut list, and leaves field keys such as Mod+Enter alone',
  async () => {
    const eslint = new ESLint()
    const settings = "const open = (event: KeyboardEvent) => event.metaKey && !event.shiftKey && event.key === ','"
    const cases = [
      {
        source: settings,
        filePath: 'apps/web/src/app/policy.ts',
        errors: 1,
      },
      {
        source: "const dictate = (event: KeyboardEvent) => event.code === 'KeyT' && (event.altKey || event.ctrlKey)",
        filePath: 'apps/web/src/app/policy.ts',
        errors: 1,
      },
      {
        source: "const open = (event: KeyboardEvent) => event.ctrlKey && event.key.toLowerCase() === 'a'",
        filePath: 'apps/web/src/app/policy.ts',
        errors: 1,
      },
      {
        source: "const send = (event: KeyboardEvent) => (event.metaKey || event.ctrlKey) && event.key === 'Enter'",
        filePath: 'apps/web/src/app/policy.ts',
        errors: 0,
      },
      {
        source: "const undo = (event: KeyboardEvent) => (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z'",
        filePath: 'apps/web/src/titan/editor.ts',
        errors: 0,
      },
      {
        source: "const typed = (event: KeyboardEvent) => !event.metaKey && !event.ctrlKey && event.key === 'a'",
        filePath: 'apps/web/src/app/policy.ts',
        errors: 0,
      },
      {
        source: "const selected = (event: KeyboardEvent, mode: string) => event.ctrlKey && mode === 'a'",
        filePath: 'apps/web/src/app/policy.ts',
        errors: 0,
      },
      {
        source: settings,
        filePath: 'apps/web/src/shared/shortcuts.ts',
        errors: 0,
      },
    ]

    for (const {
      source,
      filePath,
      errors,
    } of cases) {
      const results = await eslint.lintText(
        source,
        { filePath },
      )
      expect(results.map(result => result.fatalErrorCount)).toEqual([0])
      const rejected = results.flatMap(result => result.messages)
        .filter(message => message.ruleId === 'othrys/app-shortcuts')
      expect(
        rejected,
        `${filePath}: ${source}`,
      ).toHaveLength(errors)
    }
  },
)

test(
  'the message, live-chat and connection paths reject scans of every card or session, deep copies and directory listings',
  async () => {
    const eslint = new ESLint()
    const cases = [
      {
        source: 'const ids = Object.keys(state.cards)',
        filePath: 'apps/server/messages/send-cli.ts',
        errors: 1,
      },
      {
        source: 'for (const session of Object.values(snapshot.sessions)) session.id',
        filePath: 'apps/server/chat/log-capture.ts',
        errors: 1,
      },
      {
        source: 'const copy = structuredClone(state)',
        filePath: 'apps/server/chat/log-rows.ts',
        errors: 1,
      },
      {
        source: "import { readdirSync } from 'node:fs'; const names = readdirSync(folder)",
        filePath: 'apps/server/app/server-state.ts',
        errors: 1,
      },
      {
        source: "import fs from 'node:fs'; const names = fs.readdirSync(folder)",
        filePath: 'apps/server/chat/log-read.ts',
        errors: 1,
      },
      {
        source: 'const labels = Object.keys(message.labels)',
        filePath: 'apps/server/messages/send-cli.ts',
        errors: 0,
      },
      {
        source: 'const ids = Object.keys(state.cards)',
        filePath: 'apps/server/tasks/cards.ts',
        errors: 0,
      },
    ]

    for (const {
      source,
      filePath,
      errors,
    } of cases) {
      const results = await eslint.lintText(
        source,
        { filePath },
      )
      expect(results.map(result => result.fatalErrorCount)).toEqual([0])
      const rejected = results.flatMap(result => result.messages)
        .filter(message => message.ruleId === 'no-restricted-syntax')
      expect(
        rejected,
        source,
      ).toHaveLength(errors)
    }
  },
)

test(
  'only the shared home puts something in a Titan\'s updates or changes the list',
  async () => {
    const eslint = new ESLint()
    const elsewhere = 'apps/server/schedules/notices.ts'
    const cases = [
      {
        source: "writer.append({ event: { type: 'titan.wakes-observed', data } })",
        filePath: elsewhere,
        errors: 1,
      },
      {
        source: 'state.contextNotes = [...notes, note]',
        filePath: elsewhere,
        errors: 1,
      },
      {
        source: 'state.contextNotes.push(note)',
        filePath: 'apps/server/messages/send-cli.ts',
        errors: 1,
      },
      {
        source: "const heard = event.type === 'titan.wakes-observed'",
        filePath: elsewhere,
        errors: 0,
      },
      {
        source: 'const pending = state.contextNotes?.filter(note => note.report)',
        filePath: elsewhere,
        errors: 0,
      },
      {
        source: "const change = { type: 'titan.wakes-observed', data }",
        filePath: 'apps/server/titan/queue-updates.ts',
        errors: 0,
      },
    ]

    for (const {
      source,
      filePath,
      errors,
    } of cases) {
      const results = await eslint.lintText(
        source,
        { filePath },
      )
      const rejected = results.flatMap(result => result.messages)
        .filter(message => message.message.includes('one updates queue'))
      expect(
        rejected,
        source,
      ).toHaveLength(errors)
    }
  },
)

const REJECTED_IN_TESTS = [
  "rmSync(join(process.env.OTHRYS_HOME!, 'titans'), { recursive: true })",
  "rmSync(join(othrysHome(), 'usage'), { recursive: true, force: true })",
  'const started = Date.now()',
  'const today = new Date()',
  'const startedAt = performance.now()',
  'await new Promise(resolve => setTimeout(resolve, 500))',
  "import { setTimeout as sleep } from 'node:timers/promises'",
  'await page.waitForTimeout(500)',
  'vi.useFakeTimers()',
  'await page.clock.setFixedTime(0)',
  'vi.setSystemTime(0)',
  'vi.runAllTicks()',
  'vi.runToLastTimerAsync()',
  "vi.mock('#store/store.ts')",
  "vi.mock('../../apps/server/store/store.ts', () => ({}))",
  "test('saves', async () => {}, 60_000)",
  'beforeAll(async () => {}, 60_000)',
  "await until({ what: 'the card', check: () => card, timeoutMs: 60_000 })",
  'await expect.poll(() => count, { timeout: 30_000 }).toBe(2)',
  "await expect(page.getByText('Saved')).toBeVisible({ timeout: 30_000 })",
]
const ACCEPTED_IN_TESTS = [
  "removeScratch({ path: join(process.env.OTHRYS_HOME!, 'titans') })",
  'rmSync(folderOfThisTest, { recursive: true })',
  "const due = new Date('2026-01-05T10:00:00Z')",
  "await until({ what: 'the card', check: () => card })",
  "vi.mock('node:fs')",
  'await expect.poll(() => count).toBe(2)',
  'await new Promise(resolve => setImmediate(resolve))',
  'expect(value).toEqual({ timeout: 30_000 })',
  'store.toJSON({ timeout: 1 })',
]

const mockOf = ({ path }: { path: string }) => `vi.mock(
  '${path}',
  async () => {
    const real = await vi.importActual<typeof import('${path}')>('${path}')

    return real
  },
)
`

test(
  'a test rejects the real clock, sleeps, its own fake timers, mocks of Othrys modules and longer time limits only on lines the branch adds or changes',
  async () => {
    const repo = realpathSync(mkdtempSync(join(
      tmpdir(),
      'othrys-lint-',
    )))
    const git = ({ args }: { args: string[] }) => execFileSync(
      'git',
      [
        '-c',
        'user.name=Lint',
        '-c',
        'user.email=lint@example.com',
        ...args,
      ],
      { cwd: repo },
    )

    try {
      mkdirSync(join(
        repo,
        'tests',
      ))
      const old = join(
        repo,
        'tests/old.test.ts',
      )
      const added = join(
        repo,
        'tests/added.test.ts',
      )
      const moved = join(
        repo,
        'tests/tasks/moved.test.ts',
      )
      const movedText = 'const started = Date.now()\nawait page.waitForTimeout(500)\nexpect(started).toBe(1)\n'
      writeFileSync(
        old,
        `vi.useFakeTimers()\nconst started = Date.now()\nvi.\n  useRealTimers\n  ()\n${mockOf({ path: '#store/store.ts' })}`,
      )

      writeFileSync(
        join(
          repo,
          'tests/before.test.ts',
        ),
        movedText,
      )
      mkdirSync(dirname(moved))

      for (const args of [
        [
          'init',
          '--quiet',
        ],
        [
          'add',
          '.',
        ],
        [
          'commit',
          '--quiet',
          '--message=old tests',
        ],
        [
          'update-ref',
          'refs/remotes/origin/main',
          'HEAD',
        ],
        [
          'mv',
          'tests/before.test.ts',
          moved,
        ],
      ]) {
        git({ args })
      }

      writeFileSync(
        moved,
        `${movedText}const today = new Date()\n`,
      )

      writeFileSync(
        old,
        `vi.useFakeTimers()\nconst started = Date.now()\nvi.\n  useFakeTimers\n  ()\nconst today = new Date()\n${mockOf({ path: '#tasks/store.ts' })}vi.mock('#tasks/cards.ts')\n`,
      )
      writeFileSync(
        added,
        `${[
          ...REJECTED_IN_TESTS,
          ...ACCEPTED_IN_TESTS,
        ].join('\n')}\n`,
      )

      await new ESLint().lintText(
        'const started = Date.now()\n',
        {
          filePath: join(
            import.meta.dirname,
            'rename-cache.test.ts',
          ),
        },
      )
      const results = await new ESLint({
        cwd: repo,
        overrideConfigFile: join(
          import.meta.dirname,
          '../../eslint.config.js',
        ),
      }).lintFiles([
        old,
        added,
        moved,
      ])
      const linesFor = ({ filePath }: { filePath: string }) => results
        .find(result => result.filePath === filePath)
        ?.messages
        .filter(message => message.ruleId === 'othrys/test-determinism')
        .map(message => message.line)
      const rejectedLines = REJECTED_IN_TESTS.map((
        _source,
        index,
      ) => index + 1)

      expect(results.map(result => result.fatalErrorCount)).toEqual([
        0,
        0,
        0,
      ])
      expect(linesFor({ filePath: old })).toEqual([
        3,
        6,
        15,
      ])
      expect(linesFor({ filePath: added })).toEqual(rejectedLines)
      expect(linesFor({ filePath: moved })).toEqual([4])
    } finally {
      rmSync(
        repo,
        { recursive: true },
      )
    }
  },
)

test(
  'Web Push sending and key generation stay in the notification adapter',
  async () => {
    const eslint = new ESLint()
    const source = "import { sendNotification } from 'web-push'; sendNotification(subscription, payload)"

    for (const {
      file,
      errors,
    } of [
        {
          file: 'apps/server/notifications/send.ts',
          errors: 0,
        },
        {
          file: 'apps/server/tasks/notification-policy.ts',
          errors: 1,
        },
        {
          file: 'tests/notifications/provider-policy.test.ts',
          errors: 1,
        },
      ]) {
      const results = await eslint.lintText(
        source,
        { filePath: file },
      )
      const rejected = results.flatMap(result => result.messages).filter(message => message.ruleId === 'no-restricted-imports')
      expect(rejected).toHaveLength(errors)
    }
  },
)

test(
  'browser push access stays in its adapter and the worker respects the supported browser floor',
  async () => {
    const eslint = new ESLint()
    const forbidden = await eslint.lintText(
      'navigator.serviceWorker.register("/other.js"); Notification.requestPermission();',
      { filePath: 'apps/web/src/app/push-boundary-probe.ts' },
    )
    expect(forbidden.flatMap(result => result.messages).filter(message => message.ruleId === 'no-restricted-properties')).toHaveLength(2)
    const allowed = await eslint.lintText(
      'navigator.serviceWorker.register("/notifications-worker.js"); Notification.requestPermission();',
      { filePath: 'apps/web/src/notifications/browser.ts' },
    )
    expect(allowed.flatMap(result => result.messages).filter(message => message.ruleId === 'no-restricted-properties')).toHaveLength(0)
    const unsupported = await eslint.lintText(
      'Promise.withResolvers();',
      { filePath: 'apps/web/src/notifications/worker.ts' },
    )
    expect(unsupported.flatMap(result => result.messages).filter(message => message.ruleId === 'no-restricted-properties')).toHaveLength(1)

    for (const filePath of [
      'apps/web/src/app/native-push-probe.ts',
      'apps/web/src/notifications/browser.android.ts',
    ]) {
      const results = await eslint.lintText(
        'window.othrysNotifications.postMessage("made-up request");',
        { filePath },
      )
      const rejected = results.flatMap(result => result.messages).filter(message => message.ruleId === 'no-restricted-properties')
      expect(rejected).toHaveLength(filePath.includes('browser.android') ? 0 : 1)
    }
  },
)
