import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { ESLint } from 'eslint'
import { beforeAll, expect, test } from 'vitest'

const ROOT = join(
  import.meta.dirname,
  '..',
)
let changedTest: string

beforeAll(() => {
  const directory = mkdtempSync(join(
    ROOT,
    'tests/lint-probe-',
  ))
  const probe = join(
    directory,
    'probe.test.ts',
  )
  writeFileSync(
    probe,
    '',
  )
  changedTest = relative(
    ROOT,
    probe,
  )

  return () => rmSync(
    directory,
    { recursive: true },
  )
})

test(
  'only the Node watcher assignment and cloned React handlers keep positional signatures',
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
    ]

    for (const {
      source,
      errors,
    } of cases) {
      const results = await eslint.lintText(
        source,
        { filePath: 'tests/signature-policy.ts' },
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
        { filePath: 'ui/src/shell/policy.tsx' },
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
  'the message, live-chat and connection paths reject scans of every card or session, deep copies and directory listings',
  async () => {
    const eslint = new ESLint()
    const cases = [
      {
        source: 'const ids = Object.keys(state.cards)',
        filePath: 'server/titan/send-cli.ts',
        errors: 1,
      },
      {
        source: 'for (const session of Object.values(snapshot.sessions)) session.id',
        filePath: 'server/chat/capture.ts',
        errors: 1,
      },
      {
        source: 'const copy = structuredClone(state)',
        filePath: 'server/chat/rows.ts',
        errors: 1,
      },
      {
        source: "import { readdirSync } from 'node:fs'; const names = readdirSync(folder)",
        filePath: 'server/core/server-state.ts',
        errors: 1,
      },
      {
        source: "import fs from 'node:fs'; const names = fs.readdirSync(folder)",
        filePath: 'server/chat/read.ts',
        errors: 1,
      },
      {
        source: 'const labels = Object.keys(message.labels)',
        filePath: 'server/titan/send-cli.ts',
        errors: 0,
      },
      {
        source: 'const ids = Object.keys(state.cards)',
        filePath: 'server/tasks/cards.ts',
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
  'a changed test file rejects the real clock, sleeps, its own fake timers, mocks of Othrys modules and longer time limits',
  async () => {
    const eslint = new ESLint()
    const rejected = [
      'const started = Date.now()',
      'const today = new Date()',
      'const started = performance.now()',
      'await new Promise(resolve => setTimeout(resolve, 500))',
      "import { setTimeout as sleep } from 'node:timers/promises'",
      'await page.waitForTimeout(500)',
      'vi.useFakeTimers()',
      'vi.setSystemTime(0)',
      'vi.runAllTicks()',
      'vi.runToLastTimerAsync()',
      "vi.mock('#core/store.ts')",
      "vi.mock('../server/core/store.ts', () => ({}))",
      "test('saves', async () => {}, 60_000)",
      'beforeAll(async () => {}, 60_000)',
      "await until({ what: 'the card', check: () => card, timeoutMs: 60_000 })",
      'await expect.poll(() => count, { timeout: 30_000 }).toBe(2)',
      "await expect(page.getByText('Saved')).toBeVisible({ timeout: 30_000 })",
    ]
    const accepted = [
      "const due = new Date('2026-01-05T10:00:00Z')",
      "await until({ what: 'the card', check: () => card })",
      "vi.mock('node:fs')",
      'await expect.poll(() => count).toBe(2)',
      'expect(value).toEqual({ timeout: 30_000 })',
      'store.toJSON({ timeout: 1 })',
      'await new Promise(resolve => setImmediate(resolve))',
    ]
    const cases = [
      ...rejected.map(source => ({
        source,
        filePath: changedTest,
        errors: 1,
      })),
      ...accepted.map(source => ({
        source,
        filePath: changedTest,
        errors: 0,
      })),
      {
        source: 'vi.useFakeTimers(); const today = new Date()',
        filePath: 'tests/unchanged-policy.test.ts',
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
      const restricted = results.flatMap(result => result.messages)
        .filter(message => message.ruleId === 'no-restricted-syntax')
      expect(
        restricted,
        source,
      ).toHaveLength(errors)
    }
  },
)
