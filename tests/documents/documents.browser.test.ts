// Runs for: apps/server/documents, apps/server/drawings, apps/web/src/chat, apps/web/src/drawings, apps/web/src/memory, apps/web/src/poleis
// Holds: which polis a document belongs to, by its header, by the task that names it or to none; the list that loads while scrolling; the search through all of them and its field; a document's picture, its link to another document and a change to its text; an HTML document as its page in a locked frame, readable before it is packed and packed again only after a change, and its text; a document's path in a chat as a link that opens it; and a drawing in the list, which opens on its task.
import { fakeLavish } from '../setup/lavish.ts'
import { beforeEach } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Locator } from 'playwright-core'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import type { DocumentEntry } from '#documents/list.ts'
import { memoryPath, saveMemory } from '#memory/files.ts'
import { othrysHome } from '#store/paths.ts'
import { localToken } from '#app/server-state.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { removeScratch } from '../setup/scratch.ts'
import { taskFolder } from '../setup/task-folder.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { holdSends, openTitan } from '../setup/browser/page.ts'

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
  const mine = await othrys.titan()
  const theirs = await othrys.titan()
  onTestFinished(() => editSettings({
    change: ({ document }) => {
      document.poleis = kept
      delete document.titans[mine.id]!.polis
      delete document.titans[theirs.id]!.polis
    },
  }))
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
      file: 'belongs/bold.md',
      content: '---\ntitle: **Plan** for the shop\n---\n\n# Plan for the shop\n',
    })
    expect(await titles({ polis: '' })).toContain('Plan for the shop')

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
    await page.locator('iframe').contentFrame()
      .getByText('Written as a page')
      .waitFor()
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
  'the address of an HTML document opens that one only and is locked in',
  async () => {
    const { mine } = await inPoleis()
    write({
      file: 'locked/one.html',
      content: '<title>Page one</title><p>The first</p>',
    })
    write({
      file: 'locked/two.html',
      content: '<title>Page two</title><p>The second</p>',
    })
    const page = await mine.page()
    const ask = ({ file }: { file: string }) => page.send({
      name: 'documents',
      args: [
        'page',
        file,
      ],
    })
    const address = async ({ file }: { file: string }) => new URL(
      (await ask({ file }) as unknown as { address: string }).address,
      `http://127.0.0.1:${othrys.port()}`,
    )
    const one = await address({ file: 'documents/locked/one.html' })
    const two = await address({ file: 'documents/locked/two.html' })
    expect(await ask({ file: 'documents/locked/one.html' })).toMatchObject({ whole: true })
    const opened = await fetch(one)
    const policy = opened.headers.get('content-security-policy')
    expect(await opened.text()).toContain('The first')
    expect(policy).toMatch(/^sandbox [^;]*allow-scripts/)
    expect(policy).not.toContain('allow-same-origin')
    expect(policy).toContain("default-src 'none'")
    expect(one.href).not.toContain(localToken())

    two.searchParams.set(
      'key',
      one.searchParams.get('key')!,
    )
    expect((await fetch(two)).status).toBe(401)
    two.searchParams.delete('key')
    expect((await fetch(two)).status).toBe(401)
    expect(await ask({ file: 'documents/../settings.json' })).toMatchObject({ type: 'error' })
    expect(await page.send({
      name: 'documents',
      args: [
        'page',
        'documents/locked/one.html',
        'packed',
        'extra',
      ],
    })).toMatchObject({ type: 'error' })
    page.close()
  },
)

test(
  'a page takes in its sibling picture even when PATH has no external tools',
  async () => {
    const { mine } = await inPoleis()
    vi.stubEnv(
      'PATH',
      mkdtempSync(join(
        tmpdir(),
        'no-packer-',
      )),
    )
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    write({
      file: 'unpacked/dot.png',
      content: PIXEL,
    })
    write({
      file: 'unpacked/page.html',
      content: '<p>Plain words</p><img src="dot.png" alt="A dot">',
    })
    const page = await mine.page()
    const ask = ({ args }: { args: string[] }) => page.send({
      name: 'documents',
      args: [
        'page',
        'documents/unpacked/page.html',
        ...args,
      ],
    })
    const plain = await ask({ args: [] }) as unknown as {
      address: string
      whole: boolean
    }
    expect(plain.whole).toBe(false)
    expect(await ask({ args: ['packed'] })).toMatchObject({ whole: true })
    const opened = await fetch(new URL(
      plain.address,
      `http://127.0.0.1:${othrys.port()}`,
    ))
    const html = await opened.text()
    expect(html).toContain('Plain words')
    expect(html).toMatch(/data:image\/png;name=[a-f0-9]+;base64,/)
    page.close()
  },
)

test(
  'a page with a module beside it gets a new packed address when a module that one imports changes',
  async () => {
    const { mine } = await inPoleis()
    write({
      file: 'modules/main.mjs',
      content: 'import { word } from "./dep.mjs"; document.body.append(word)',
    })
    const dependency = write({
      file: 'modules/dep.mjs',
      content: 'export const word = "first"',
    })
    write({
      file: 'modules/page.html',
      content: '<p>Modules</p><script type="module" src="main.mjs"></script>',
    })
    const page = await mine.page()

    const packed = async () => {
      const answer = await page.send({
        name: 'documents',
        args: [
          'page',
          'documents/modules/page.html',
          'packed',
        ],
      }) as unknown as {
        address: string
        whole: boolean
      }
      expect(answer.whole).toBe(true)

      return answer.address
    }

    const before = await packed()
    expect(await packed()).toBe(before)
    writeFileSync(
      dependency,
      'export const word = "second, and longer"',
    )
    expect(await packed()).not.toBe(before)
    page.close()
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

test.each([
  {
    screen: 'a computer',
    viewport: {
      width: 1280,
      height: 800,
    },
  },
  {
    screen: 'a phone',
    viewport: {
      width: 390,
      height: 844,
    },
  },
])(
  'on $screen a document with a long title is named inside its sentence, and opens inside its window with the way out in sight',
  async ({ viewport }) => {
    const titan = await othrys.titan()
    const title = `Three offers compared, ${'with their prices and limits, '.repeat(5)}for the second year`
    write({
      file: 'linked/long-title.md',
      content: headed({
        title,
        titan: titan.id,
        date: '2026-11-05',
        text: 'The middle one is enough.',
      }),
    })
    othrys.claude.plan({
      titan: titan.id,
      text: 'Which offer?',
      reply: 'It is in documents/linked/long-title.md, all of it.',
    })
    await titan.chat({ text: 'Which offer?' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport,
    })
    onTestFinished(() => page.close())
    const chat = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`)
    const link = chat.getByRole(
      'button',
      { name: title },
    )
    await link.waitFor()
    const sentence = await link.evaluate(element => {
      const lines = [...element.getClientRects()]
      const text = document.createTreeWalker(
        element.closest('p')!,
        NodeFilter.SHOW_TEXT,
      )
      let after = text.nextNode()

      while (after && !after.textContent!.includes('all of it.')) {
        after = text.nextNode()
      }

      const range = document.createRange()
      range.selectNodeContents(after!)

      return {
        lines: lines.length,
        first: {
          x: lines[0]!.x,
          y: lines[0]!.y,
        },
        gap: Math.abs(range.getClientRects()[0]!.y - lines.at(-1)!.y),
      }
    })
    expect(sentence.lines).toBeGreaterThan(1)
    expect(sentence.gap).toBeLessThan(4)

    await page.mouse.click(
      sentence.first.x + 8,
      sentence.first.y + 8,
    )
    const opened = page.getByRole(
      'dialog',
      { name: title },
    )
    await opened.getByText('The middle one is enough.').waitFor()
    const edges = ({ locator }: { locator: Locator }) => locator.evaluate(element => {
      const {
        left,
        right,
      } = element.getBoundingClientRect()

      return {
        left,
        right,
      }
    })
    const around = await edges({ locator: opened })

    for (const locator of [
      opened.getByRole('document'),
      opened.getByRole(
        'button',
        { name: 'Close' },
      ),
    ]) {
      const {
        left,
        right,
      } = await edges({ locator })
      expect(left).toBeGreaterThanOrEqual(around.left)
      expect(right).toBeLessThanOrEqual(around.right)
    }
  },
)

test(
  'words find every document of the polis by title, Titan, project, date and text, in any order, without accents and written together, titles first',
  async () => {
    const { mine } = await inPoleis()
    editSettings({
      change: ({ document }) => {
        document.titans[mine.id]!.name = 'Atalanta'
      },
    })

    for (let index = 0; index < MORE_THAN_A_PAGE; index++) {
      write({
        file: `found/${index}.md`,
        content: headed({
          title: `Filler ${index}`,
          titan: mine.id,
          date: '2026-10-20',
        }),
      })
    }

    write({
      file: 'found/oldest.md',
      content: headed({
        title: 'Which printer for the labels',
        titan: mine.id,
        date: '2026-01-02',
      }),
    })
    write({
      file: 'found/prices.md',
      content: headed({
        title: 'Prices',
        titan: mine.id,
        date: '2026-10-22',
        text: `${'Paper first. '.repeat(40)}The **label** printer costs more. [Shop](https://hidden.example/)`,
      }),
    })
    write({
      file: 'found/table.md',
      content: headed({
        title: 'Shops',
        titan: mine.id,
        date: '2026-10-20',
        text: 'Look at ![the shelf](shelf.png).\n\n| Shop | Orders |\n| --- | ---: |\n| North | 12 zebras |',
      }),
    })
    write({
      file: 'found/friend.html',
      content: `<!--\n---\ntitle: Bring a friend\ntitan: ${mine.id}\nproject: Job Board\ndate: 2026-10-21\n---\n--><script>const concealed = 1</script><p>João&nbsp;Silva asked &amp; got none</p>`,
    })
    write({
      file: 'found/stops.md',
      content: headed({
        title: 'Waiting',
        titan: mine.id,
        date: '2026-10-19',
        text: 'Then a Titan stops.',
      }),
    })
    const page = await mine.page()
    const search = async ({
      query,
      after = 0,
    }: {
      query: string
      after?: number
    }) => await page.send({
      name: 'documents',
      args: [
        'list',
        'mine',
        String(after),
        query,
      ],
    }) as unknown as {
      documents: DocumentEntry[]
      total: number
    }
    const titles = async ({ query }: { query: string }) =>
      (await search({ query })).documents.map(({ title }) => title)
    const marked = ({
      text,
      ranges,
    }: NonNullable<DocumentEntry['excerpt']>) => ranges.map(({
      from,
      to,
    }) => text.slice(
      from,
      to,
    ))

    const [
      byTitle,
      byText,
    ] = (await search({ query: 'LABEL printer' })).documents
    expect(byTitle).toMatchObject({ title: 'Which printer for the labels' })
    expect(byTitle!.excerpt).toBeUndefined()
    expect(byText).toMatchObject({ title: 'Prices' })
    expect(marked(byText!.excerpt!)).toEqual([
      'label',
      'printer',
    ])
    expect(byText!.excerpt!.text).toMatch(/^….*The label printer costs more/)

    const [friend] = (await search({ query: 'joaosilva' })).documents
    expect(friend).toMatchObject({ title: 'Bring a friend' })
    expect(marked(friend!.excerpt!)).toEqual(['João Silva'])
    expect(friend!.excerpt!.text).toContain('asked & got none')

    const [picture] = (await search({ query: 'shelf' })).documents
    expect(picture!.excerpt!.text).toContain('Look at the shelf.')
    const [table] = (await search({ query: 'zebras' })).documents
    expect(table!.excerpt!.text).toContain('Orders North 12 zebras')

    expect(await titles({ query: 'silva jobboard 2026-10-21 bring' })).toEqual(['Bring a friend'])
    expect(await titles({ query: 'atalanta costs' })).toEqual(['Prices'])
    expect(await titles({ query: 'concealed' })).toEqual([])
    expect(await titles({ query: 'hidden.example' })).toEqual([])
    expect(await titles({ query: 'printer zeppelin' })).toEqual([])
    expect(await titles({ query: 'titans' })).toEqual([])
    expect(await titles({ query: 'titan stops' })).toEqual(['Waiting'])

    const firstPage = await search({ query: 'filler' })
    const secondPage = await search({
      query: 'filler',
      after: firstPage.documents.length,
    })
    expect(firstPage.total).toBe(MORE_THAN_A_PAGE)
    expect(new Set([
      ...firstPage.documents,
      ...secondPage.documents,
    ].map(({ file }) => file)).size).toBe(MORE_THAN_A_PAGE)

    write({
      file: 'found/prices.md',
      content: headed({
        title: 'Prices',
        titan: mine.id,
        date: '2026-10-22',
        text: 'Rewritten about scissors.',
      }),
    })
    expect(await titles({ query: 'scissors' })).toEqual(['Prices'])
    page.close()
  },
)

const openDocuments = async ({
  titanId,
  ...options
}: {
  titanId: string
  touch?: boolean
  viewport?: {
    width: number
    height: number
  }
}) => {
  const page = await openTitan({
    port: othrys.port(),
    titanId,
    ...options,
  })
  await page.goto(`http://127.0.0.1:${othrys.port()}/settings/poleis/`)
  await page.getByRole(
    'region',
    {
      name: 'mine',
      exact: true,
    },
  ).getByRole(
    'button',
    { name: /^Documents/ },
  )
    .click()
  const list = page.getByRole(
    'dialog',
    { name: 'Documents of mine' },
  )
  await list.getByRole('listitem').first()
    .waitFor()
  const field = list.getByRole(
    'combobox',
    { name: 'Search documents' },
  )

  return {
    page,
    list,
    field,
    hasCursor: () => field.evaluate(element => element === document.activeElement),
  }
}

test(
  'the search field keeps the last list pale until the answer, opens a hit with arrows and Enter, and Escape empties it first',
  async () => {
    const { mine } = await inPoleis()

    for (const [
      index,
      title,
    ] of [
        'Bread',
        'Bread with seeds',
        'Soup',
      ].entries()) {
      write({
        file: `typed/${index}.md`,
        content: headed({
          title,
          titan: mine.id,
          date: `2026-11-0${9 - index}`,
          text: `All about number ${index}.`,
        }),
      })
    }

    const {
      page,
      list,
      field,
      hasCursor,
    } = await openDocuments({ titanId: mine.id })
    const rows = list.getByRole('listitem')
    const size = await list.boundingBox()
    await expect.poll(hasCursor).toBe(true)

    const letGo = await holdSends({ page })
    await page.keyboard.type('soup')
    await list.locator('[data-pending]').waitFor()
    expect(await rows.count()).toBe(3)
    await page.keyboard.press('Enter')
    await letGo()
    await page.getByRole(
      'dialog',
      { name: 'Soup' },
    ).getByText('All about number 2.')
      .waitFor()
    await page.keyboard.press('Escape')
    await expect.poll(() => rows.count()).toBe(1)
    expect(await field.inputValue()).toBe('soup')

    await field.fill('bread')
    await expect.poll(() => rows.count()).toBe(2)
    await field.press('ArrowDown')
    await field.press('Enter')
    await page.getByRole(
      'dialog',
      { name: 'Bread with seeds' },
    ).waitFor()
    await page.keyboard.press('Escape')

    await field.fill('zeppelin')
    await list.getByText('Nothing found.').waitFor()
    expect(await list.boundingBox()).toEqual(size)
    await field.press('Escape')
    expect(await field.inputValue()).toBe('')
    await expect.poll(() => rows.count()).toBe(3)
    await field.press('Escape')
    await list.waitFor({ state: 'detached' })
  },
)

test(
  'on a touch screen the search field waits for a tap',
  async () => {
    const { mine } = await inPoleis()
    write({
      file: 'touch/one.md',
      content: headed({
        title: 'Read on the phone',
        titan: mine.id,
        date: '2026-11-01',
      }),
    })
    const {
      field,
      list,
      hasCursor,
    } = await openDocuments({
      titanId: mine.id,
      touch: true,
    })
    expect(await hasCursor()).toBe(false)
    await field.tap()
    await field.fill('phone')
    await expect.poll(() => list.locator('mark').count()).toBeGreaterThan(0)
  },
)

test(
  'a found title and its line read the same as without the search, whatever the order of the words and also when two words share letters',
  async () => {
    const { mine } = await inPoleis()
    write({
      file: 'marked/person.md',
      content: headed({
        title: 'João Silva',
        titan: mine.id,
        date: '2026-11-02',
        text: 'The plan is ready.',
      }),
    })
    write({
      file: 'marked/plants.md',
      content: headed({
        title: 'Planting',
        titan: mine.id,
        date: '2026-11-01',
        text: 'Seeds are ready.',
      }),
    })
    const {
      field,
      list,
    } = await openDocuments({ titanId: mine.id })
    const titles = list.locator('li b')
    const lines = list.locator('li b + span')
    const marks = list.locator('li mark')

    await field.fill('silva joão plan')
    await expect.poll(() => titles.allTextContents()).toEqual(['João Silva'])
    expect(await lines.allTextContents()).toEqual(['The plan is ready.'])
    expect(await marks.allTextContents()).toEqual([
      'João',
      'Silva',
      'plan',
    ])

    await field.fill('plan pla ready')
    await expect.poll(() => titles.allTextContents()).toEqual([
      'João Silva',
      'Planting',
    ])
    expect(await lines.allTextContents()).toEqual([
      'The plan is ready.',
      'Seeds are ready.',
    ])
    expect(await marks.allTextContents()).toEqual([
      'plan',
      'ready',
      'Plan',
      'ready',
    ])
  },
)

test.for([
  {
    name: 'computer',
    viewport: {
      width: 1440,
      height: 900,
    },
    touch: false,
  },
  {
    name: 'phone',
    viewport: {
      width: 390,
      height: 844,
    },
    touch: true,
  },
])(
  '$name: an HTML document shows as its page with the picture beside it, its text one press away, opened from the list and from a link in another document',
  async ({
    viewport,
    touch,
  }) => {
    const { mine } = await inPoleis()
    const source = `<!--\n${headed({
      title: 'A page',
      titan: mine.id,
      date: '2027-01-02',
    })}--><p>Written by hand</p><img src="dot.png" alt="A dot"><script>document.querySelector('p').textContent = 'Written by its script'</script>`
    write({
      file: 'pages/dot.png',
      content: PIXEL,
    })
    const path = write({
      file: 'pages/page.html',
      content: source,
    })
    write({
      file: 'pages/guide.md',
      content: headed({
        title: 'A guide',
        titan: mine.id,
        date: '2027-01-01',
        text: 'See [the page](page.html).',
      }),
    })
    const { page } = await openDocuments({
      titanId: mine.id,
      viewport,
      touch,
    })
    const frame = page.locator('iframe').last()
    const inside = frame.contentFrame()
    const hasPicture = () => expect.poll(() => inside.getByAltText('A dot').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1)
    await page.getByRole(
      'button',
      { name: 'A page' },
    ).click()
    await inside.getByText('Written by its script').waitFor()
    await hasPicture()

    await page.getByRole(
      'radio',
      { name: 'Raw' },
    ).click()
    const text = page.getByRole(
      'textbox',
      { name: 'A page text' },
    )
    expect(await text.inputValue()).toBe(source)
    await text.fill(source.replace(
      'by its script',
      'once more',
    ))
    await page.getByRole(
      'radio',
      { name: 'Page' },
    ).click()
    await inside.getByText('Written once more').waitFor()
    expect(readFileSync(
      path,
      'utf8',
    )).toContain('once more')
    await hasPicture()
    await inside.getByText('Written once more').click()
    await page.keyboard.press('Escape')
    await frame.waitFor({ state: 'detached' })

    await page.getByRole(
      'button',
      { name: 'A guide' },
    ).click()
    await page.getByRole(
      'button',
      { name: 'the page' },
    ).click()
    await inside.getByText('Written once more').waitFor()
  },
)

test(
  'a page with a picture beside it can be read before the picture is packed, stays where it was read when the picture comes, also when that page gets its size late, and is packed again only after a change',
  async () => {
    const { mine } = await inPoleis()
    const picture = write({
      file: 'long/dot.png',
      content: PIXEL,
    })
    const importedStyle = write({
      file: 'long/imported.css',
      content: 'p { color: rgb(12, 34, 56); }',
    })
    write({
      file: 'long/main.css',
      content: '@import "imported.css";',
    })
    const lines = Array.from(
      { length: 80 },
      (
        _,
        index,
      ) => `<p>Line ${index}.</p>`,
    )
    write({
      file: 'long/page.html',
      content: `<!--\n${headed({
        title: 'A long page',
        titan: mine.id,
        date: '2027-01-03',
      })}--><!doctype html><link rel="stylesheet" href="main.css"><nav style="position: fixed; top: 0; width: 100%; height: 20px"></nav><img src="dot.png" alt="A dot" style="display: block; width: 300px">${lines.join('')}`,
    })
    const { page } = await openDocuments({ titanId: mine.id })
    const frames = page.locator('iframe')
    const row = page.getByRole(
      'button',
      { name: 'A long page' },
    )

    const open = async () => {
      await row.click()
      const shown = frames.last().contentFrame()
      await shown.getByText('Line 40.').waitFor()

      return shown
    }

    const close = async () => {
      await page.keyboard.press('Escape')
      await frames.last().waitFor({ state: 'detached' })
    }

    const pictureHeight = () => frames.last().contentFrame()
      .getByAltText('A dot')
      .evaluate(image => image.getBoundingClientRect().height)
    const place = () => frames.last().contentFrame()
      .getByText('Line 40.')
      .evaluate(line => Math.round(line.getBoundingClientRect().top))

    await page.evaluate(() => {
      const send = WebSocket.prototype.send
      const held: (() => void)[] = []

      // eslint-disable-next-line othrys/object-params -- WebSocket owns its send signature.
      WebSocket.prototype.send = function (message) {
        const request = typeof message === 'string' ? JSON.parse(message) : undefined

        if (request?.name === 'documents' && request.args?.includes('packed')) {
          held.push(() => send.call(
            this,
            message,
          ))

          return
        }

        send.call(
          this,
          message,
        )
      }

      Object.assign(
        window,
        {
          releasePacking: () => {
            WebSocket.prototype.send = send
            held.forEach(release => release())
          },
        },
      )
    })
    const plain = await open()
    await plain.getByText('Line 40.').evaluate(line => line.scrollIntoView())
    await expect.poll(place).toBeLessThan(5)
    const readAt = await place()
    expect(await pictureHeight()).toBeLessThan(300)
    const lateSize = await page.addStyleTag({ content: 'iframe[tabindex="-1"] { width: 0 !important; height: 0 !important }' })
    await page.evaluate(() => (window as unknown as { releasePacking(): void }).releasePacking())
    await frames.last().contentFrame()
      .locator('img[src^="data:"]')
      .waitFor({ state: 'attached' })
    await expect.poll(() => frames.last().contentFrame()
      .locator('html')
      .evaluate(root => `${document.readyState} ${root.style.colorScheme}`)).toMatch(/^complete \w/)
    await lateSize.evaluate(style => {
      style.textContent = 'iframe[tabindex="-1"] { height: 0 !important }'
    })
    await expect.poll(() => frames.last().contentFrame()
      .locator('html')
      .evaluate(() => new Promise<number>(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(innerWidth)))
      }))).toBeGreaterThan(0)
    await lateSize.evaluate(style => (style as HTMLElement).remove())
    await expect.poll(async () => [
      await frames.count(),
      await pictureHeight(),
    ]).toEqual([
      1,
      300,
    ])
    expect(await place()).toBe(readAt)
    await close()

    await open()
    expect(await pictureHeight()).toBe(300)
    const cachedAddress = await frames.last().getAttribute('src')
    await close()

    const changed = new Date('2026-01-05T10:00:00Z')
    utimesSync(
      picture,
      changed,
      changed,
    )
    await open()
    await expect.poll(() => frames.last().getAttribute('src')).not.toBe(cachedAddress)
    await expect.poll(pictureHeight).toBe(300)
    const beforeStyleChange = await frames.last().getAttribute('src')
    await close()
    writeFileSync(
      importedStyle,
      'p { color: rgb(98, 76, 54); padding-left: 1px; }',
    )
    await open()
    await expect.poll(() => frames.last().getAttribute('src')).not.toBe(beforeStyleChange)
    await expect.poll(() => frames.last().contentFrame()
      .getByText('Line 40.')
      .evaluate(element => getComputedStyle(element).color)).toBe('rgb(98, 76, 54)')
  },
)

test(
  'a page scrolled at the moment it has loaded stays there',
  async () => {
    const { mine } = await inPoleis()
    write({
      file: 'scrolled/page.html',
      content: `<!--\n${headed({
        title: 'A page to scroll',
        titan: mine.id,
        date: '2027-01-04',
      })}--><!doctype html><p id="last" style="margin-top: 3000px; height: 3000px">The last part.</p>`,
    })
    const { page } = await openDocuments({ titanId: mine.id })
    await page.addInitScript(() => addEventListener(
      'message',
      ({ data }) => {
        const last = document.getElementById('last')

        if (last && data?.othrys?.scrollTo) {
          requestAnimationFrame(() => {
            last.scrollIntoView()
            requestAnimationFrame(() => {
              last.title = String(Math.round(last.getBoundingClientRect().top))
            })
          })
        }
      },
    ))
    await page.getByRole(
      'button',
      { name: 'A page to scroll' },
    ).click()
    const last = page.locator('iframe').last()
      .contentFrame()
      .getByText('The last part.')
    await expect.poll(() => last.getAttribute('title')).toBe('0')
  },
)

async function polisWithDrawing({ title }: { title: string }) {
  const { mine } = await inPoleis()
  await mine.owner({
    args: [
      'task',
      'create',
      '--no-start',
      '--key',
      'shelf',
      '--title',
      'Sort the shelf',
    ],
  })
  const folder = mkdtempSync(join(
    tmpdir(),
    'pages-',
  ))
  onTestFinished(() => rmSync(
    folder,
    {
      recursive: true,
      force: true,
    },
  ))
  const file = join(
    folder,
    'shelf.html',
  )

  for (const wood of [
    'walnut',
    'birch',
  ]) {
    writeFileSync(
      file,
      `<!doctype html><title>${title}</title><p>All in ${wood}</p>`,
    )
    await mine.owner({
      args: [
        'drawing',
        '--task',
        'shelf',
        '--page',
        file,
      ],
    })
  }

  return mine
}

test(
  'a drawing stands once in the Documents of its polis and is found by the words of its newest version',
  async () => {
    const mine = await polisWithDrawing({ title: 'Three ways to sort' })
    const commands = await mine.page()
    const found = async ({
      polis,
      query,
    }: {
      polis: string
      query: string
    }) => (await commands.send({
      name: 'documents',
      args: [
        'list',
        polis,
        '0',
        query,
      ],
    }) as unknown as { documents: DocumentEntry[] }).documents.map(({ title }) => title)
    expect(await found({
      polis: 'mine',
      query: 'three ways',
    })).toEqual(['Three ways to sort'])
    expect(await found({
      polis: 'mine',
      query: 'birch shelf',
    })).toEqual(['Three ways to sort'])
    expect(await found({
      polis: 'mine',
      query: 'walnut',
    })).toEqual([])
    expect(await found({
      polis: 'theirs',
      query: 'birch',
    })).toEqual([])
    commands.close()
  },
)

test(
  'a drawing found in the Documents names its task and opens on it',
  async () => {
    const mine = await polisWithDrawing({ title: 'Two shop windows' })
    const {
      page,
      list,
      field,
    } = await openDocuments({ titanId: mine.id })
    await field.fill('two shop')
    await expect.poll(() => list.getByRole('listitem').count()).toBe(1)
    const row = list.getByRole(
      'button',
      { name: 'Two shop windows' },
    )
    expect(await row.innerText()).toContain('Sort the shelf')
    await row.click()
    const drawing = page.getByRole(
      'region',
      { name: 'Drawing Two shop windows' },
    )
    await drawing.locator('iframe').contentFrame()
      .getByText('All in birch')
      .waitFor()
    await page.keyboard.press('Escape')
    await drawing.waitFor({ state: 'detached' })
    await page.getByRole(
      'dialog',
      { name: 'Sort the shelf' },
    ).waitFor()
  },
)

beforeEach(() => { fakeLavish() })
