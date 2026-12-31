// Runs for: apps/web/src/memory, apps/web/src/titan, apps/web/src/settings, apps/web/src/tasks
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Locator } from 'playwright-core'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { othrysHome } from '#store/paths.ts'
import { memoryFilePath } from '../setup/memory-path.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const write = ({
  path,
  text,
}: {
  path: string
  text: string
}) => {
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    text,
  )
  onTestFinished(() => rmSync(
    path,
    { force: true },
  ))
}

test(
  'settings.json, a memory file, the documents and a card\'s Activity open again as they were, before the server answers',
  async () => {
    write({
      path: memoryFilePath({ file: 'owner.md' }),
      text: 'Tea, never coffee',
    })
    write({
      path: join(
        othrysHome(),
        'documents',
        'plan.md',
      ),
      text: '---\ntitle: The reopened plan\nkind: notes\ndate: 2026-12-01\n---\n\nText\n',
    })
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Reopened card',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    const click = ({
      role,
      name,
    }: {
      role: 'button' | 'radio' | 'tab'
      name: string | RegExp
    }) => page.getByRole(
      role,
      {
        name,
        exact: typeof name === 'string',
      },
    ).first()
      .click()
    const escape = () => page.keyboard.press('Escape')
    const settings = page.getByRole(
      'textbox',
      { name: 'settings.json text' },
    )

    const activity = async () => {
      await page.locator('[data-task]').filter({ hasText: 'Reopened card' })
        .getByRole(
          'button',
          { name: 'Reopened card' },
        )
        .first()
        .click()
      await click({
        role: 'tab',
        name: 'Activity',
      })
    }

    const places: {
      open(): Promise<void>
      shown: Locator
      close(): Promise<void>
    }[] = [
      {
        open: () => click({
          role: 'radio',
          name: 'JSON',
        }),
        shown: settings,
        close: () => click({
          role: 'radio',
          name: 'Visual',
        }),
      },
      {
        open: () => click({
          role: 'button',
          name: /^Your preferences/,
        }),
        shown: page.getByRole('dialog').getByText('Tea, never coffee'),
        close: escape,
      },
      {
        open: () => click({
          role: 'button',
          name: /documents/i,
        }),
        shown: page.getByRole('dialog').getByText('The reopened plan'),
        close: escape,
      },
    ]

    await activity()
    const updates = page.getByRole(
      'region',
      { name: 'Task activity' },
    )
    await updates.getByText('Created').first()
      .waitFor()
    await escape()
    await updates.waitFor({ state: 'detached' })
    await click({
      role: 'button',
      name: 'Settings',
    })
    await click({
      role: 'button',
      name: 'Titans and projects',
    })

    for (const {
      open,
      shown,
      close,
    } of places) {
      await open()
      await shown.waitFor()
      await expect.poll(async () => shown === settings ? settings.inputValue() : 'read').not.toBe('')
      await close()
      await shown.waitFor({ state: 'detached' })
    }

    await page.evaluate(() => {
      WebSocket.prototype.send = () => undefined
    })

    for (const {
      open,
      shown,
      close,
    } of places) {
      await open()
      await shown.waitFor()
      await close()
    }

    await click({
      role: 'radio',
      name: 'JSON',
    })
    expect(await settings.inputValue()).toContain('"titans"')
    await click({
      role: 'button',
      name: 'Close Settings',
    })
    await activity()
    await updates.getByText('Created').first()
      .waitFor()
    expect(await updates.getByText(/^Loading/).count()).toBe(0)
  },
)
