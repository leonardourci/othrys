import { mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { memoryDir } from '#memory/files.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

const PHONE = {
  width: 390,
  height: 844,
}

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'on a phone the Memory view opens a file from the nav sheet, follows edits on disk until the owner types, keeps the owner\'s text and saves it',
  async () => {
    const path = join(
      memoryDir(),
      'projects',
      'phone.md',
    )
    mkdirSync(
      join(
        memoryDir(),
        'projects',
      ),
      { recursive: true },
    )
    writeFileSync(
      path,
      'first',
    )
    const modified = new Date('2026-11-01T00:00:00.000Z')
    utimesSync(
      path,
      modified,
      modified,
    )
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: PHONE,
      touch: true,
    })
    await page.getByRole(
      'button',
      { name: 'Open navigation' },
    ).click()
    await page.getByRole(
      'dialog',
      { name: 'Navigation' },
    )
      .getByRole(
        'button',
        { name: 'Memory' },
      )
      .click()
    await page.getByRole(
      'region',
      { name: 'Projects' },
    )
      .getByRole(
        'button',
        { name: /^projects\/phone\.md/ },
      )
      .click()
    const text = page.getByRole(
      'textbox',
      { name: 'projects/phone.md text' },
    )
    const shows = ({ value }: { value: string }) => until({
      what: `the editor to show "${value}"`,
      check: async () => await text.inputValue() === value,
    })
    await shows({ value: 'first' })

    const replacement = `${path}.tmp`
    writeFileSync(
      replacement,
      'agent',
    )
    utimesSync(
      replacement,
      modified,
      modified,
    )
    renameSync(
      replacement,
      path,
    )
    await shows({ value: 'agent' })

    await text.fill('mine')
    writeFileSync(
      path,
      'third, from an agent',
    )
    await page.getByText('This file changed on disk while you edited it.').waitFor()
    await expect(text.inputValue()).resolves.toBe('mine')

    await page.getByRole(
      'button',
      { name: 'Save' },
    ).click()
    await until({
      what: 'the owner\'s text on disk',
      check: () => readFileSync(
        path,
        'utf8',
      ) === 'mine',
    })
    await page.getByText('Unsaved changes').waitFor({ state: 'hidden' })
    await expect(text.inputValue()).resolves.toBe('mine')
  },
)
