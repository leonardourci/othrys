// Runs for: apps/server/titan, apps/web/src/titan
// Holds: a Titan's card in Settings: a folder picked by its path, also one that another Titan has, and its accounts, of which the last one stays; the choice of a keeper for a project two Titans show; and the search, which shows only the Titans, projects and memories whose name has the words.
import { rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { memoryPath, saveMemory } from '#memory/files.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { openTitan } from '../setup/browser/page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const openCard = async ({
  name,
  limits,
}: {
  name: string
  limits({ titan }: { titan: Titan }): {
    folders: string[]
    accounts: string[]
  }
}) => {
  const titan = await othrys.titan()
  editSettings({
    change: ({ document }) => {
      Object.assign(
        document.titans[titan.id]!,
        {
          name,
          ...limits({ titan }),
        },
      )
    },
  })
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
  })
  await page.goto(`http://127.0.0.1:${othrys.port()}/settings/titans/`)

  return {
    page,
    titan,
    card: page.getByRole(
      'region',
      {
        name,
        exact: true,
      },
    ),
  }
}

test(
  'a Titan changes on its card: its folders from the folders on this computer, also one another Titan has, and its accounts',
  async () => {
    const {
      page,
      titan,
      card: mine,
    } = await openCard({
      name: 'Clio',
      limits: ({ titan }) => ({
        folders: [titan.folder({ name: 'mine' })],
        accounts: ['claude:test'],
      }),
    })
    const theirs = titan.folder({ name: 'theirs' })
    const other = await othrys.titan()
    editSettings({
      change: ({ document }) => {
        document.titans[other.id]!.folders = [theirs]
      },
    })
    const own = () => savedSettings().titans[titan.id]!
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
    expect(await choice({ name: /^theirs/ }).isDisabled()).toBe(false)
    expect(await choice({ name: /^mine/ }).isDisabled()).toBe(true)
    await field.fill(`${dirname(added)}/add`)
    await choice({ name: /^mine/ }).waitFor({ state: 'detached' })
    await field.press('Enter')
    const folders = () => own().folders ?? []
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
      check: () => own().accounts?.join() === 'claude:test,codex:test',
    })
    await mine.getByRole(
      'button',
      { name: 'Remove claude:test' },
    ).click()
    await until({
      what: 'the account to leave',
      check: () => own().accounts?.join() === 'codex:test',
    })
  },
)

test(
  'two accounts removed from a Titan one right after the other are both gone',
  async () => {
    const { accounts } = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        Object.values(document.titans).forEach(titan => delete titan.accounts)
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
    const {
      titan,
      card,
    } = await openCard({
      name: 'Erato',
      limits: () => ({
        folders: [],
        accounts: [
          'claude:test',
          'codex:test',
          'claude:spare',
        ],
      }),
    })
    const crosses = card.getByRole(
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
      what: 'both accounts to leave the Titan',
      check: () => savedSettings().titans[titan.id]!.accounts?.join() === 'claude:spare',
    })
  },
)

test(
  'a project two Titans show asks which one keeps it, and one that a single Titan shows does not',
  async () => {
    const {
      page,
      titan,
      card,
    } = await openCard({
      name: 'Thalia',
      limits: () => ({
        folders: [],
        accounts: ['claude:test'],
      }),
    })
    const second = await othrys.titan()
    const repo = titan.folder({ name: 'shared-app' })
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.projects['shared-app']
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.projects['shared-app'] = {
          repo,
          titans: [titan.id],
        }
      },
    })
    await card.getByText('shared-app').first()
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
  'the search of Settings finds a project, a Titan and its memory by name, also a memory nothing uses any more, and shows only these, without changing what is saved',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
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
        document.titans[titan.id]!.name = 'Eurídice'
        document.titans[titan.id]!.accounts = ['claude:test']
        document.titans[other.id]!.name = 'Harbour'
        document.titans[other.id]!.accounts = ['claude:test']
        document.projects['tulip-shop'] = { titans: [titan.id] }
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
    const region = ({ name }: { name: string }) => page.getByRole(
      'region',
      {
        name,
        exact: true,
      },
    )
    await search.fill('euridice')
    await region({ name: 'Eurídice' }).getByRole(
      'button',
      { name: /^Eurídice(?!.*KB)/ },
    )
      .first()
      .waitFor()
    expect(await region({ name: 'Harbour' }).count()).toBe(0)
    expect(await region({ name: 'Projects' }).count()).toBe(0)

    await search.fill('shop tulip')
    const projects = region({ name: 'Eurídice' }).getByRole(
      'list',
      { name: 'Projects' },
    )
    await projects.waitFor()
    expect(await projects.getByRole('listitem').count()).toBe(1)
    expect(await region({ name: 'Harbour' }).count()).toBe(0)
    expect(await region({ name: 'Eurídice' }).getByRole(
      'list',
      { name: 'Folders' },
    )
      .count()).toBe(0)

    await search.fill('gone long')
    await region({ name: 'Shared by all' }).getByRole(
      'button',
      { name: /^projects\/long-gone\.md/ },
    )
      .waitFor()
    expect(await region({ name: 'Eurídice' }).count()).toBe(0)

    await search.fill('harbour')
    await region({ name: 'Harbour' }).getByRole(
      'list',
      { name: 'Accounts' },
    )
      .getByText('claude:test')
      .waitFor()
    expect(await region({ name: 'Eurídice' }).count()).toBe(0)
    expect(savedSettings().titans[other.id]!.accounts).toEqual(['claude:test'])
  },
)
