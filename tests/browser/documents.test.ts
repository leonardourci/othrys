import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import type { DocumentEntry } from '#documents/list.ts'
import { memoryPath, saveMemory } from '#memory/files.ts'
import { othrysHome } from '#store/paths.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { removeScratch } from '../setup/scratch.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { openTitan } from './page.ts'

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const MORE_THAN_A_PAGE = 45

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const write = ({
  file,
  content,
}: {
  file: string
  content: string | Buffer
}) => {
  const path = join(
    othrysHome(),
    'documents',
    file,
  )
  mkdirSync(
    dirname(path),
    { recursive: true },
  )
  writeFileSync(
    path,
    content,
  )
  onTestFinished(() => rmSync(
    path,
    { force: true },
  ))

  return path
}

const headed = ({
  title,
  titan,
  date,
  text = '',
}: {
  title: string
  titan: string
  date: string
  text?: string
}) => `---\ntitle: ${title}\nkind: notes\ntitan: ${titan}\ndate: ${date}\n---\n\n${text}\n`

const inPoleis = async () => {
  const kept = savedSettings().poleis
  onTestFinished(() => editSettings({
    change: ({ document }) => {
      document.poleis = kept
    },
  }))
  const mine = await othrys.titan()
  const theirs = await othrys.titan()
  editSettings({
    change: ({ document }) => {
      document.poleis = Object.fromEntries([
        'mine',
        'theirs',
      ].map(name => [
        name,
        {
          folders: [],
          accounts: ['claude:test'],
        },
      ]))
      document.titans[mine.id]!.polis = 'mine'
      document.titans[theirs.id]!.polis = 'theirs'
    },
  })

  return {
    mine,
    theirs,
  }
}

test(
  'a document belongs to the polis its header names, else to the one of the task that names it, else to no polis, also after either changes, and nothing outside the folder opens',
  async () => {
    const {
      mine,
      theirs,
    } = await inPoleis()
    removeScratch({
      path: join(
        othrysHome(),
        'documents',
      ),
    })
    const page = await mine.page()
    const documents = ({ args }: { args: string[] }) => page.send({
      name: 'documents',
      args,
    })
    expect(await documents({ args: ['count'] })).toMatchObject({
      type: 'receipt',
      counts: {},
    })
    write({
      file: 'belongs/headed.md',
      content: headed({
        title: 'Headed',
        titan: mine.id,
        date: '2026-11-02',
      }),
    })
    const named = write({
      file: 'belongs/named.md',
      content: '# Named by a task\n',
    })
    write({
      file: 'belongs/loose.md',
      content: '# Loose\n',
    })
    await theirs.owner({
      args: [
        'task',
        'create',
        '--title',
        'Names a document',
        '--key',
        'names-a-document',
        '--no-start',
      ],
    })
    const titles = async ({ polis }: { polis: string }) => (await documents({
      args: [
        'list',
        polis,
        '0',
      ],
    }) as unknown as { documents: DocumentEntry[] }).documents.map(({ title }) => title)
    expect(await titles({ polis: 'theirs' })).toEqual([])
    await theirs.owner({
      args: [
        'outcome',
        'names-a-document',
        'done',
        '--note',
        `Written down in ${named}`,
      ],
    })
    expect(await titles({ polis: 'mine' })).toEqual(['Headed'])
    expect(await titles({ polis: 'theirs' })).toEqual(['Named by a task'])
    expect(await titles({ polis: '' })).toContain('Loose')

    write({
      file: 'belongs/drawing/parts/part.md',
      content: '# Part of a drawing\n',
    })
    write({
      file: 'belongs/drawing/copy.md',
      content: '# Copy in a drawing\n',
    })
    write({
      file: 'belongs/drawing/parts/deep.md',
      content: '---\ntitle: Written deep down\n---\n',
    })
    const shared = await titles({ polis: '' })
    expect(shared).toContain('Written deep down')
    expect(shared).not.toContain('Part of a drawing')
    expect(shared).not.toContain('Copy in a drawing')

    editSettings({
      change: ({ document }) => {
        document.projects['Shared App'] = {
          titans: [],
          poleis: [
            'mine',
            'theirs',
          ],
        }
      },
    })
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.projects['Shared App']
      },
    }))
    const ofBoth = write({
      file: 'belongs/both.md',
      content: '---\ntitle: For both\nproject: Shared App\ndate: 2026-10-30\n---\n',
    })
    expect(await titles({ polis: 'mine' })).toContain('For both')
    expect(await titles({ polis: 'theirs' })).toContain('For both')
    rmSync(ofBoth)

    const longAgo = new Date('2026-01-01T00:00:00.000Z')
    utimesSync(
      dirname(named),
      longAgo,
      longAgo,
    )
    expect(await titles({ polis: 'mine' })).toEqual(['Headed'])
    write({
      file: 'belongs/later.md',
      content: headed({
        title: 'Written later',
        titan: mine.id,
        date: '2026-11-03',
      }),
    })
    write({
      file: 'belongs/loose.md',
      content: headed({
        title: 'Claimed',
        titan: mine.id,
        date: '2026-11-01',
      }),
    })
    expect(await titles({ polis: 'mine' })).toEqual([
      'Written later',
      'Headed',
      'Claimed',
    ])
    expect(await documents({
      args: [
        'list',
        'mine',
        '-1',
      ],
    })).toMatchObject({ type: 'error' })

    for (const file of [
      'documents/../settings.json',
      'documents/belongs/../../token',
      'documents/belongs/missing.md',
    ]) {
      expect(await page.send({
        name: 'memory',
        args: [
          'read',
          file,
        ],
      })).toMatchObject({ type: 'error' })
    }

    page.close()
  },
)

test(
  'a polis shows its archive, and its documents open newest first, load as they scroll, and one shows its picture, leads to another and saves what is typed',
  async () => {
    const { mine } = await inPoleis()

    for (let index = 0; index < MORE_THAN_A_PAGE; index++) {
      write({
        file: `many/${index}.md`,
        content: headed({
          title: `Older ${index}`,
          titan: mine.id,
          date: '2026-10-01',
        }),
      })
    }

    write({
      file: 'many/shot.png',
      content: PIXEL,
    })
    write({
      file: 'many/other.md',
      content: headed({
        title: 'The other one',
        titan: mine.id,
        date: '2026-10-02',
        text: 'You came by the link.',
      }),
    })
    write({
      file: 'many/page.html',
      content: '<p>Written as a page</p>',
    })
    const newest = write({
      file: 'many/newest.md',
      content: headed({
        title: 'The newest',
        titan: mine.id,
        date: '2026-12-01',
        text: '![A screen](shot.png)\n\nSee [the other one](other.md) [the page](page.html) and [a broken address](%E0%A4.md).',
      }),
    })
    const archive = 'archive/mine.md'
    saveMemory({
      file: archive,
      text: '# Archive\n',
    })
    onTestFinished(() => rmSync(memoryPath({ file: archive })))
    const page = await openTitan({
      port: othrys.port(),
      titanId: mine.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/poleis/`)
    const card = page.getByRole(
      'region',
      {
        name: 'mine',
        exact: true,
      },
    )
    await card.getByRole(
      'button',
      { name: /^Archive/ },
    ).waitFor()
    await card.getByRole(
      'button',
      { name: /^Documents/ },
    ).click()
    const list = page.getByRole(
      'dialog',
      { name: 'Documents of mine' },
    )
    const rows = list.getByRole('listitem')
    await rows.first().getByText('The newest')
      .waitFor()
    await until({
      what: 'the rest of the list to load while scrolling',
      check: async () => {
        await rows.last().scrollIntoViewIfNeeded()

        return await rows.count() > MORE_THAN_A_PAGE
      },
    })

    await rows.first().getByRole('button')
      .click()
    const document = page.getByRole(
      'dialog',
      { name: 'The newest' },
    )
    const picture = document.locator('img').first()
    await until({
      what: 'the picture beside the document to load',
      check: () => picture.evaluate(image => (image as HTMLImageElement).naturalWidth === 1),
    })
    expect(await document.getByText('kind: notes').count()).toBe(0)
    await document.getByText('a broken address').waitFor()
    await document.getByRole(
      'button',
      { name: 'the other one' },
    ).click()
    await page.getByText('You came by the link.').waitFor()
    await page.keyboard.press('Escape')
    expect(await rows.count()).toBeGreaterThan(MORE_THAN_A_PAGE)

    await rows.first().getByRole('button')
      .click()
    await document.getByRole(
      'button',
      { name: 'the page' },
    ).click()
    const rawPage = page.getByRole(
      'textbox',
      { name: 'page.html text' },
    )
    await until({
      what: 'the page to open as raw text',
      check: async () => await rawPage.inputValue() === '<p>Written as a page</p>',
    })
    await page.keyboard.press('Escape')

    await rows.first().getByRole('button')
      .click()
    await document.getByRole(
      'radio',
      { name: 'Raw' },
    ).click()
    const text = document.getByRole(
      'textbox',
      { name: 'The newest text' },
    )
    await text.fill('Changed in Othrys')
    await until({
      what: 'the typed text on disk',
      check: () => readFileSync(
        newest,
        'utf8',
      ) === 'Changed in Othrys',
    })
  },
)

test(
  'a document\'s path in a chat is a link by its title that opens the document, a path without a document stays text, and a task\'s own documents open from its chat only',
  async () => {
    const titan = await othrys.titan()
    const { worker } = await titan.startTask({ key: 'writes' })
    const task = (await titan.task({ key: 'writes' })).id as string
    const own = join(
      taskFolder({ task }),
      'documents',
      'found.md',
    )
    mkdirSync(
      dirname(own),
      { recursive: true },
    )
    writeFileSync(
      own,
      '# What I found\n\nIt was the cache.\n',
    )
    write({
      file: 'linked/prices.md',
      content: headed({
        title: 'Prices of paper',
        titan: titan.id,
        date: '2026-11-04',
        text: 'Twelve kinds.',
      }),
    })
    write({
      file: 'linked/plan/index.html',
      content: '<title>The plan</title><p>Drawn</p>',
    })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Where is it written?',
      reply: [
        `In ${othrysHome()}/documents/linked/prices.md and \`documents/linked/plan/index.html\`.`,
        'By words: [the list](documents/linked/prices.md)',
        'Gone: documents/linked/never.md',
        `Its own: ${own}`,
      ].join('\n\n'),
    })
    await titan.chat({ text: 'Where is it written?' })
    othrys.claude.plan({
      match: ({ text }) => text.includes('And yours?'),
      reply: `Mine: ${own}`,
    })
    await titan.owner({
      args: [
        'send',
        '--task',
        'writes',
        '--text',
        'And yours?',
      ],
    })
    await expect.poll(() => worker.received.join('\n')).toContain('And yours?')
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const chat = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`)
    await chat.getByText('In Prices of paper and The plan.').waitFor()
    await chat.getByText('Gone: documents/linked/never.md').waitFor()
    await chat.getByText(`Its own: ${own}`).waitFor()
    expect(await page.getByRole('alert').count()).toBe(0)

    await chat.getByRole(
      'button',
      { name: 'the list' },
    ).click()
    await page.getByRole(
      'dialog',
      { name: 'Prices of paper' },
    ).getByText('Twelve kinds.')
      .waitFor()
    await page.keyboard.press('Escape')
    await chat.getByRole(
      'button',
      { name: 'The plan' },
    ).click()
    await page.getByRole(
      'dialog',
      { name: 'The plan' },
    ).waitFor()
    await page.keyboard.press('Escape')

    await page.locator(`[data-column] [data-card="${task}"]`).click()
    await page.locator('.task-chat').getByRole(
      'button',
      { name: 'What I found' },
    )
      .click()
    await page.getByRole(
      'dialog',
      { name: 'What I found' },
    ).getByText('It was the cache.')
      .waitFor()

    const other = await (await othrys.titan()).page()
    const file = `tasks/${task}/documents/found.md`
    expect(await other.send({
      name: 'memory',
      args: [
        'read',
        file,
      ],
    })).toMatchObject({ type: 'error' })
    expect(await other.send({
      name: 'documents',
      args: [
        'title',
        file,
      ],
    })).not.toHaveProperty('title')
    other.close()
  },
)
