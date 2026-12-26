// Runs for: apps/server/projects, apps/web/src/poleis, apps/web/src/projects
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { startOthrys, type Othrys } from '../setup/othrys.ts'
import { columnOf } from '../setup/settings-file.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'Add project on the board opens plain folders, adds a repository at once, marks added ones, adds a plain folder from inside it, and Enter right after opening a folder adds only its first repository',
  async () => {
    const titan = await othrys.titan()
    const work = titan.folder({ name: 'work' })
    const papers = titan.folder({ name: 'papers' })
    const notes = join(
      work,
      'notes',
    )
    const shop = join(
      work,
      'shop',
    )

    for (const repository of [
      notes,
      shop,
    ]) {
      execFileSync(
        'git',
        [
          'init',
          '--quiet',
          repository,
        ],
      )
    }

    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'idea',
        '--title',
        'An idea',
      ],
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())
    const board = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const window = page.getByRole(
      'dialog',
      { name: 'Add project' },
    )
    const field = window.getByRole(
      'combobox',
      { name: 'Folder' },
    )
    const row = ({ name }: { name: string }) => window.getByRole(
      'option',
      { name: new RegExp(`^${name}\\b`) },
    )

    const openWindowIn = async ({ folder }: { folder: string }) => {
      await board.getByRole(
        'button',
        {
          name: 'Add project',
          exact: true,
        },
      ).click()
      await field.fill(`${folder}/`)
    }

    const added = ({ name }: { name: string }) => board.getByRole(
      'list',
      { name: 'Projects' },
    ).getByRole(
      'listitem',
      {
        name,
        exact: true,
      },
    )
      .waitFor()

    await openWindowIn({ folder: dirname(work) })
    await row({ name: 'work' }).click()
    await row({ name: 'shop' }).waitFor()
    await field.press('Enter')
    await window.waitFor({ state: 'detached' })
    await added({ name: 'notes' })
    expect(columnOf({ path: work })).toBeUndefined()

    await openWindowIn({ folder: work })
    await expect.poll(() => row({ name: 'notes' }).isDisabled()).toBe(true)
    await row({ name: 'shop' }).click()
    await added({ name: 'shop' })

    await openWindowIn({ folder: dirname(papers) })
    await row({ name: 'papers' }).click()
    await expect.poll(() => window.getByRole('option').count()).toBe(1)
    await row({ name: 'papers' }).click()
    await added({ name: 'papers' })
    expect(columnOf({ path: papers })).toBe('papers')
  },
)
