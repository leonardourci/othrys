// Runs for: apps/server/settings, apps/web/src/settings
// Holds: the JSON view marks a changed line with its old value, undoes and redoes with the keyboard, keeps unsaved text while another view shows, saves nothing with a mistake and marks it; an edit on disk shows at once and never replaces unsaved text.
import { cpSync, renameSync } from 'node:fs'
import type { Page } from 'playwright-core'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { settingsPath } from '#settings/file.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const openJson = async () => {
  const { fontSize } = savedSettings().global
  editSettings({
    change: ({ document }) => {
      document.global.fontSize = 14
    },
  })
  onTestFinished(() => editSettings({
    change: ({ document }) => {
      document.global.fontSize = fontSize
    },
  }))
  const titan = await othrys.titan()
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
  })
  await page.goto(`http://127.0.0.1:${othrys.port()}/settings/appearance/`)
  await page.getByRole(
    'radio',
    { name: 'JSON' },
  ).click()
  const field = page.getByRole(
    'textbox',
    { name: 'settings.json text' },
  )
  await until({
    what: 'the saved text in the field',
    check: async () => (await field.inputValue()).includes('"fontSize": 14'),
  })

  return {
    page,
    field,
    typeSize: async ({ size }: { size: number }) => {
      await field.evaluate(element => {
        const input = element as HTMLTextAreaElement
        const [
          , key,
          value,
        ] = /("fontSize": )(\d+)/.exec(input.value)!
        const start = input.value.indexOf(key!) + key!.length
        input.focus()
        input.setSelectionRange(
          start,
          start + value!.length,
        )
      })
      await page.keyboard.type(String(size))
    },
  }
}

const status = ({
  page,
  text,
}: {
  page: Page
  text: string
}) => page.getByRole('status').getByText(
  text,
  { exact: true },
)
  .waitFor()

test(
  'the JSON view shows what changed, takes a change back and forth, keeps unsaved text, and saves only what is right',
  async () => {
    const {
      page,
      field,
      typeSize,
    } = await openJson()
    await status({
      page,
      text: 'Everything is saved',
    })
    await typeSize({ size: 16 })
    await status({
      page,
      text: '1 change, not saved yet',
    })
    await page.getByText(
      'was 14',
      { exact: true },
    ).waitFor()

    await field.press('ControlOrMeta+z')
    await status({
      page,
      text: 'Everything is saved',
    })
    await field.press('ControlOrMeta+Shift+z')
    await status({
      page,
      text: '1 change, not saved yet',
    })
    await page.getByRole(
      'radio',
      { name: 'Visual' },
    ).click()
    await page.getByRole(
      'radiogroup',
      { name: 'Theme' },
    ).waitFor()
    await page.getByRole(
      'radio',
      { name: 'JSON' },
    ).click()
    await status({
      page,
      text: '1 change, not saved yet',
    })

    await typeSize({ size: 99 })
    const save = page.getByRole(
      'button',
      {
        name: 'Save',
        exact: true,
      },
    )
    await save.click()
    await status({
      page,
      text: 'Not saved: 1 mistake',
    })
    await page.getByText(
      'takes at most 20',
      { exact: true },
    ).waitFor()
    expect(savedSettings().global.fontSize).toBe(14)

    await typeSize({ size: 17 })
    await field.press('ControlOrMeta+s')
    await status({
      page,
      text: 'Everything is saved',
    })
    expect(savedSettings().global.fontSize).toBe(17)
    expect(await save.isDisabled()).toBe(true)
  },
)

test(
  'an edit on disk shows in the JSON view at once, and beside unsaved text it changes only what the marks compare with',
  async () => {
    const {
      page,
      field,
      typeSize,
    } = await openJson()
    editSettings({
      change: ({ document }) => {
        document.global.logDays = 21
      },
    })
    await until({
      what: 'the edit on disk in the field',
      check: async () => (await field.inputValue()).includes('"logDays": 21'),
    })

    await typeSize({ size: 18 })
    editSettings({
      change: ({ document }) => {
        document.global.fontSize = 15
      },
    })
    await page.getByText(
      'was 15',
      { exact: true },
    ).waitFor()
    expect(await field.inputValue()).toContain('"fontSize": 18')

    await page.getByRole(
      'button',
      { name: 'Undo all' },
    ).click()
    await status({
      page,
      text: 'Everything is saved',
    })
    expect(await field.inputValue()).toContain('"fontSize": 15')
  },
)

test(
  'an older settings.json put back over the file shows on an open page at once',
  async () => {
    const { field } = await openJson()
    const backup = `${settingsPath()}.backup`
    cpSync(
      settingsPath(),
      backup,
      { preserveTimestamps: true },
    )
    editSettings({
      change: ({ document }) => {
        document.global.fontSize = 19
      },
    })
    await until({
      what: 'the edit in the field',
      check: async () => (await field.inputValue()).includes('"fontSize": 19'),
    })

    renameSync(
      backup,
      settingsPath(),
    )
    await until({
      what: 'the older file in the field',
      check: async () => (await field.inputValue()).includes('"fontSize": 14'),
    })
  },
)

test(
  'letters typed in the JSON view while a save runs stay, as a change not saved yet',
  async () => {
    const {
      page,
      field,
      typeSize,
    } = await openJson()
    const held: (() => void)[] = []
    await page.routeWebSocket(
      /\/ws(\?|$)/,
      socket => {
        const server = socket.connectToServer()
        socket.onMessage(message => {
          const saves = String(message).includes('"settings-text"') && String(message).includes('"save"')

          if (saves) {
            held.push(() => server.send(message))
          } else {
            server.send(message)
          }
        })
      },
    )
    await page.reload()
    await page.getByRole(
      'radio',
      { name: 'JSON' },
    ).click()
    await until({
      what: 'the saved text in the field again',
      check: async () => (await field.inputValue()).includes('"fontSize": 14'),
    })

    await typeSize({ size: 16 })
    await field.press('ControlOrMeta+s')
    const release = await until({
      what: 'the save to go out',
      check: () => held.shift(),
    })
    await typeSize({ size: 18 })
    release()
    await until({
      what: 'the first change on disk',
      check: () => savedSettings().global.fontSize === 16,
    })
    await page.getByText(
      'was 16',
      { exact: true },
    ).waitFor()
    expect(await field.inputValue()).toContain('"fontSize": 18')
  },
)
