import { ESLint } from 'eslint'
import { expect, test } from 'vitest'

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
      expect(results).toHaveLength(1)
      expect(results[0]!.fatalErrorCount).toBe(0)
      const rejected = results.flatMap(result => result.messages)
        .filter(message => message.ruleId === 'othrys/object-params')
      expect(rejected).toHaveLength(errors)
    }
  },
)

test(
  'UI rejects native dialogs, hints, form validation, selects, pickers and native UI imports',
  async () => {
    const eslint = new ESLint()
    const sources = [
      'window.alert("Hello")',
      'const button = <button title="Hint">Open</button>',
      'const time = <time title="Yesterday">Now</time>',
      'const form = <form><input required /></form>',
      'const form = <form noValidate={false}><input required /></form>',
      'const form = <form noValidate {...props} />',
      'confirm("Continue?")',
      'window.prompt("Name")',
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

    for (const source of sources) {
      const results = await eslint.lintText(
        source,
        { filePath: 'ui/src/shell/policy.tsx' },
      )
      expect(results[0]!.fatalErrorCount).toBe(0)
      const rejected = results.flatMap(result => result.messages)
        .filter(message => message.ruleId === 'othrys/native-ui' || message.ruleId === 'no-alert')
      expect(
        rejected,
        source,
      ).toHaveLength(1)
    }

    const allowed = await eslint.lintText(
      'const form = <form {...props} noValidate><Dialog title="Update"><Button>Update</Button></Dialog></form>',
      { filePath: 'ui/src/shell/policy.tsx' },
    )
    expect(allowed.flatMap(result => result.messages).filter(message => message.ruleId === 'othrys/native-ui')).toHaveLength(0)
  },
)
