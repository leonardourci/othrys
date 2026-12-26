// Runs for: apps/server/poleis, apps/web/src/poleis
// Holds: a polis changes on its card: a folder picked by its path, with the ones other poleis have marked as taken, its accounts, of which the last one stays, and its name with its Titans; a polis without Titans is removed after asking; and the search of Settings shows only the poleis, Titans, projects and memories whose name has the words.
import { rmSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Page } from 'playwright-core'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { memoryPath, saveMemory } from '#memory/files.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const openPoleis = async ({ change }: {
  change({ titan }: { titan: Titan }): NonNullable<ReturnType<typeof savedSettings>['poleis']>
}) => {
  const kept = savedSettings().poleis
  onTestFinished(() => editSettings({
    change: ({ document }) => {
      document.poleis = kept
    },
  }))
  const titan = await othrys.titan()
  editSettings({
    change: ({ document }) => {
      document.poleis = change({ titan })
      document.titans[titan.id]!.polis = 'mine'
    },
  })
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
  })
  await page.goto(`http://127.0.0.1:${othrys.port()}/settings/poleis/`)

  return {
    page,
    titan,
  }
}

const card = ({
  page,
  name,
}: {
  page: Page
  name: string
}) => page.getByRole(
  'region',
  {
    name,
    exact: true,
  },
)

test(
  'a polis changes on its card: its folders from the folders on this computer, its accounts, and its name with its Titans',
  async () => {
    const {
      page,
      titan,
    } = await openPoleis({
      change: ({ titan }) => ({
        mine: {
          folders: [titan.folder({ name: 'mine' })],
          accounts: ['claude:test'],
        },
        theirs: {
          folders: [titan.folder({ name: 'theirs' })],
          accounts: ['claude:test'],
        },
      }),
    })
    const mine = card({
      page,
      name: 'mine',
    })
    const added = titan.folder({ name: 'added' })
    const add = mine.getByRole(
      'button',
      { name: 'Add folder' },
    )
    await add.click()
    const field = page.getByRole(
      'combobox',
      { name: 'Folder' },
    )
    await field.fill(`${dirname(added)}/`)
    const choice = ({ name }: { name: string | RegExp }) => page.getByRole(
      'option',
      { name },
    )
    await choice({ name: /^added/ }).waitFor()
    expect(await choice({ name: /^added/ }).textContent()).toBe(`added${dirname(added)}/`)
    expect(await choice({ name: /^theirs/ }).isDisabled()).toBe(true)
    expect(await choice({ name: /^mine/ }).isDisabled()).toBe(true)
    await field.fill(`${dirname(added)}/add`)
    await choice({ name: /^mine/ }).waitFor({ state: 'detached' })
    await field.press('Enter')
    const folders = () => savedSettings().poleis!.mine?.folders ?? []
    await until({
      what: 'the picked folder to save',
      check: () => folders().includes(added),
    })
    await mine.getByRole(
      'button',
      { name: `Remove ${added}` },
    ).click()
    await until({
      what: 'the removed folder to leave',
      check: () => folders().length === 1,
    })

    expect(await mine.getByRole(
      'button',
      { name: 'Remove claude:test' },
    ).count()).toBe(0)
    await mine.getByRole(
      'button',
      { name: 'Add account' },
    ).click()
    await choice({ name: 'codex:test' }).click()
    await until({
      what: 'the account to save',
      check: () => savedSettings().poleis!.mine?.accounts.join() === 'claude:test,codex:test',
    })
    await mine.getByRole(
      'button',
      { name: 'Remove claude:test' },
    ).click()
    await until({
      what: 'the account to leave',
      check: () => savedSettings().poleis!.mine?.accounts.join() === 'codex:test',
    })

    await mine.getByRole(
      'button',
      { name: 'Rename mine' },
    ).click()
    const name = page.getByRole(
      'textbox',
      { name: 'Name of mine' },
    )
    await name.fill('theirs')
    await name.press('Enter')
    await page.getByText('polis theirs already exists').filter({ visible: true })
      .waitFor()
    await mine.getByRole(
      'button',
      { name: 'Rename mine' },
    ).click()
    await name.fill('My Own')
    await name.press('Enter')
    await card({
      page,
      name: 'my-own',
    }).waitFor()
    expect(Object.keys(savedSettings().poleis!)).toEqual([
      'my-own',
      'theirs',
    ])
    expect(savedSettings().titans[titan.id]!.polis).toBe('my-own')
  },
)

test(
  'two accounts removed from a polis one right after the other are both gone',
  async () => {
    const { accounts } = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.accounts = accounts
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.accounts['claude:spare'] = {
          provider: 'claude',
          folder: `${accounts['claude:test']!.folder}-spare`,
        }
      },
    })
    const { page } = await openPoleis({
      change: () => ({
        mine: {
          folders: [],
          accounts: [
            'claude:test',
            'codex:test',
            'claude:spare',
          ],
        },
      }),
    })
    const crosses = card({
      page,
      name: 'mine',
    }).getByRole(
      'button',
      { name: /^Remove (claude|codex):test$/ },
    )
    await crosses.nth(1).waitFor()
    await crosses.evaluateAll(({
      0: first,
      1: second,
    }) => {
      (first as HTMLElement).click();
      (second as HTMLElement).click()
    })
    await until({
      what: 'both accounts to leave the polis',
      check: () => savedSettings().poleis!.mine?.accounts.join() === 'claude:spare',
    })
  },
)

test(
  'a polis no Titan is in can be removed from its icon, after asking, and one with a Titan cannot',
  async () => {
    const { page } = await openPoleis({
      change: () => ({
        mine: {
          folders: [],
          accounts: ['claude:test'],
        },
        unused: {
          folders: [],
          accounts: ['claude:test'],
        },
      }),
    })
    const look = ({ name }: { name: string }) => page.getByRole(
      'button',
      { name: `Icon and color of ${name}` },
    )
    await look({ name: 'mine' }).click()
    const dialog = page.getByRole(
      'dialog',
      { name: 'Icon and color of mine' },
    )
    await dialog.waitFor()
    expect(await dialog.getByRole(
      'button',
      { name: 'Remove mine' },
    ).count()).toBe(0)
    await page.keyboard.press('Escape')

    await look({ name: 'unused' }).click()
    await page.getByRole(
      'button',
      { name: 'Remove unused' },
    ).click()
    await page.getByRole(
      'dialog',
      { name: 'Remove unused?' },
    ).getByRole(
      'button',
      { name: 'Remove unused' },
    )
      .click()
    await card({
      page,
      name: 'unused',
    }).waitFor({ state: 'detached' })
    expect(Object.keys(savedSettings().poleis!)).toEqual(['mine'])
  },
)

test(
  'a project stands in the list of all with its folder and on the card of each of its poleis with the others named, is attached to a second polis and taken off there, and has no cross where only its folder puts it',
  async () => {
    const {
      page,
      titan,
    } = await openPoleis({
      change: ({ titan }) => ({
        mine: {
          folders: [],
          accounts: ['claude:test'],
        },
        theirs: {
          folders: [titan.folder({ name: 'theirs' })],
          accounts: ['claude:test'],
        },
      }),
    })
    const kept = savedSettings().projects
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.projects = kept
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.projects['shared-app'] = {
          repo: titan.folder({ name: 'theirs/shared-app' }),
          titans: [],
        }
      },
    })
    const projectOn = ({ polis }: { polis: string }) => card({
      page,
      name: polis,
    }).getByRole(
      'list',
      { name: 'Attached projects' },
    )
      .getByRole('listitem')
      .filter({ hasText: 'shared-app' })
    const cross = ({ polis }: { polis: string }) => projectOn({ polis }).getByRole(
      'button',
      { name: 'Take off shared-app' },
    )
    const alsoIn = ({
      polis,
      other,
    }: {
      polis: string
      other: string
    }) => projectOn({ polis }).getByRole(
      'img',
      { name: `Also in ${other}` },
    )
    await projectOn({ polis: 'theirs' }).waitFor()
    expect(await cross({ polis: 'theirs' }).count()).toBe(0)
    expect(await projectOn({ polis: 'theirs' }).getByRole('img')
      .count()).toBe(0)
    expect(await projectOn({ polis: 'mine' }).count()).toBe(0)
    expect(await card({
      page,
      name: 'Projects',
    }).textContent()).toContain('/theirs/shared-app')

    await card({
      page,
      name: 'mine',
    }).getByRole(
      'button',
      { name: 'Attach project' },
    )
      .click()
    await page.getByRole(
      'combobox',
      { name: 'Search projects' },
    ).fill('app shared')
    await page.getByRole(
      'option',
      { name: /^shared-app.*theirs$/ },
    ).click()
    await cross({ polis: 'mine' }).waitFor()
    await cross({ polis: 'theirs' }).waitFor()
    await alsoIn({
      polis: 'mine',
      other: 'theirs',
    }).waitFor()
    await alsoIn({
      polis: 'theirs',
      other: 'mine',
    }).waitFor()
    expect(savedSettings().projects['shared-app']!.poleis).toEqual([
      'theirs',
      'mine',
    ])

    await cross({ polis: 'mine' }).click()
    await projectOn({ polis: 'mine' }).waitFor({ state: 'detached' })
    await cross({ polis: 'theirs' }).waitFor({ state: 'detached' })
    await projectOn({ polis: 'theirs' }).waitFor()
    expect(savedSettings().projects['shared-app']).not.toHaveProperty('poleis')
  },
)

test(
  'the choice of a keeper names only the Titans of one polis, not one of another polis that shows the project too',
  async () => {
    const kept = savedSettings().projects
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.projects = kept
      },
    }))
    const {
      page,
      titan,
    } = await openPoleis({
      change: () => ({
        mine: {
          folders: [],
          accounts: ['claude:test'],
        },
        theirs: {
          folders: [],
          accounts: ['claude:test'],
        },
      }),
    })
    const second = await othrys.titan()
    const elsewhere = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.titans[second.id]!.polis = 'theirs'
        document.titans[elsewhere.id]!.polis = 'theirs'
        document.projects['shared-app'] = {
          repo: titan.folder({ name: 'shared-app' }),
          titans: [
            titan.id,
            elsewhere.id,
          ],
        }
      },
    })
    await card({
      page,
      name: 'theirs',
    }).getByText('shared-app')
      .first()
      .waitFor()
    const keepers = page.getByRole(
      'button',
      { name: /^Keep shared-app in / },
    )
    expect(await keepers.count()).toBe(0)

    editSettings({
      change: ({ document }) => {
        document.projects['shared-app']!.titans.push(second.id)
      },
    })
    await keepers.first().waitFor()
    expect(await keepers.count()).toBe(2)
  },
)

test(
  'the + beside the Titans of a polis makes a Titan in that polis',
  async () => {
    const { page } = await openPoleis({
      change: () => ({
        mine: {
          folders: [],
          accounts: ['claude:test'],
        },
        newcomers: {
          folders: [],
          accounts: ['claude:test'],
        },
      }),
    })
    await card({
      page,
      name: 'newcomers',
    }).getByRole(
      'button',
      { name: 'New Titan in newcomers' },
    )
      .click()
    await page.getByRole(
      'button',
      { name: 'Add to newcomers' },
    ).click()
    await until({
      what: 'a Titan in the polis',
      check: () => Object.values(savedSettings().titans).some(({ polis }) => polis === 'newcomers'),
    })
  },
)

test(
  'the search of Settings finds a project, a Titan and its memory by name, also a memory nothing uses any more, and shows only these, without changing what is saved',
  async () => {
    const titan = await othrys.titan()
    const kept = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        Object.assign(
          document,
          kept,
        )
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.poleis = Object.fromEntries([
          'garden',
          'harbour',
        ].map(name => [
          name,
          {
            folders: [],
            accounts: ['claude:test'],
          },
        ]))
        document.titans[titan.id]!.name = 'Eurídice'
        document.titans[titan.id]!.polis = 'garden'
        document.projects['tulip-shop'] = {
          titans: [],
          poleis: [
            'garden',
            'harbour',
          ],
        }
      },
    })
    const leftOver = 'projects/long-gone.md'
    saveMemory({
      file: leftOver,
      text: '# Long gone\n',
    })
    onTestFinished(() => rmSync(memoryPath({ file: leftOver })))
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/voice/`)
    const search = page.getByRole(
      'textbox',
      { name: 'Search settings' },
    )
    const polis = ({ name }: { name: string }) => page.getByRole(
      'region',
      {
        name,
        exact: true,
      },
    )
    await search.fill('euridice')
    await polis({ name: 'garden' }).getByRole(
      'button',
      { name: /^Eurídice(?!.*KB)/ },
    )
      .first()
      .waitFor()
    expect(await polis({ name: 'harbour' }).count()).toBe(0)
    expect(await polis({ name: 'Projects' }).count()).toBe(0)

    await search.fill('shop tulip')
    await polis({ name: 'harbour' }).waitFor()
    const projects = polis({ name: 'garden' }).getByRole(
      'list',
      { name: 'Attached projects' },
    )
    expect(await projects.getByRole('listitem').count()).toBe(1)
    await projects.getByRole(
      'img',
      {
        name: 'Also in harbour',
        exact: true,
      },
    ).waitFor()
    expect(await polis({ name: 'garden' }).getByRole(
      'list',
      { name: 'Folders' },
    )
      .count()).toBe(0)

    await search.fill('gone long')
    await polis({ name: 'Shared by all' }).getByRole(
      'button',
      { name: /^projects\/long-gone\.md/ },
    )
      .waitFor()
    expect(await polis({ name: 'garden' }).count()).toBe(0)

    await search.fill('harbour')
    await polis({ name: 'harbour' }).getByRole(
      'list',
      { name: 'Accounts' },
    )
      .getByText('claude:test')
      .waitFor()
    expect(await polis({ name: 'garden' }).count()).toBe(0)
    expect(savedSettings().poleis).toMatchObject({
      garden: { accounts: ['claude:test'] },
      harbour: { accounts: ['claude:test'] },
    })
  },
)
