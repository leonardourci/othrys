// Runs for: apps/server/computer
// Holds: that an agent gets nothing of a browser's bookmarks bar, neither in the list nor in the picture, in its own window and in one of the owner's.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { agentsAtWork, fakeDriver, type askComputer } from '../setup/computer.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'
import { editSettings } from '../setup/settings-file.ts'

const PAINTED = Buffer.from('painted over').toString('base64')
const MARK = 'Payroll of Acme'
const NAMED = {
  window_id: 40,
  title: 'Garden of Ana',
}
const FRAME = {
  x: 0,
  y: 0,
  w: 1000,
  h: 600,
}
const BAR = {
  x: 0,
  y: 90,
  w: 1000,
  h: 30,
}
const CHROME = {
  app: 'Google Chrome',
  rows: [
    '  - [1] AXTextField "Address and search bar" = "news.example"',
    '  - [2] AXToolbar "Bookmarks"',
    `  - [3] AXButton "${MARK}"`,
    '  - [4] AXWebArea "News"',
    '  - [5] AXToolbar "Text"',
    '  - [6] AXButton "Bold"',
  ],
  elements: [
    {
      element_index: 0,
      role: 'AXWindow',
      title: 'News',
      frame: FRAME,
    },
    {
      element_index: 1,
      parent_index: 0,
      role: 'AXTextField',
      title: 'Address and search bar',
      value: 'news.example',
    },
    {
      element_index: 2,
      parent_index: 0,
      role: 'AXToolbar',
      title: 'Bookmarks',
      frame: BAR,
    },
    {
      element_index: 3,
      parent_index: 2,
      role: 'AXButton',
      title: MARK,
      frame: BAR,
    },
    {
      element_index: 4,
      parent_index: 0,
      role: 'AXWebArea',
      title: 'News',
    },
    {
      element_index: 5,
      parent_index: 4,
      role: 'AXToolbar',
      title: 'Text',
    },
    {
      element_index: 6,
      parent_index: 5,
      role: 'AXButton',
      title: 'Bold',
    },
  ],
}
const SAFARI = {
  app: 'Safari',
  rows: [
    '  - [1] AXWebArea "News"',
    '  - [2] AXButton "Bold"',
    '  - [3] AXTextField "Address and search bar" = "news.example"',
    ' - AXGroup (Favorites bar)',
    `  - [4] AXMenuButton "${MARK}" [id=FavoritesBarButton?Type=Bookmark help="https://acme.example"]`,
  ],
  elements: [
    {
      element_index: 0,
      role: 'AXWindow',
      title: 'News',
      frame: FRAME,
    },
    {
      element_index: 4,
      parent_index: 0,
      role: 'AXMenuButton',
      title: MARK,
      automation_id: 'FavoritesBarButton?Type=Bookmark',
      frame: BAR,
    },
  ],
}

const osascript = join(
  process.env.PATH!.split(':')[0],
  'osascript',
)
const driver = fakeDriver()
let othrys: Othrys
let titan: Titan
let agents: ReturnType<typeof agentsAtWork>
let computer: ReturnType<typeof askComputer>

const asked = `${osascript}.asked`
const painter = ({ prints }: { prints?: string }) => writeFileSync(
  osascript,
  prints ? `#!/bin/sh\ncat > /dev/null\necho "$5 $6 $7" > "${asked}"\necho '${prints}'\n` : '#!/bin/sh\nexit 1\n',
  { mode: 0o755 },
)

beforeAll(async () => {
  othrys = await startOthrys()
  // KEEP: With a site on the list a look without rows is refused for its missing address already.
  editSettings({
    change: ({ document }) => {
      document.global.neverOpen = []
    },
  })
})
afterAll(() => {
  rmSync(osascript)
  rmSync(
    asked,
    { force: true },
  )
})
beforeEach(async () => {
  painter({ prints: PAINTED })
  driver.clear()
  driver.windows({ windows: [NAMED] })
  titan = await othrys.titan()
  await until({
    what: 'the empty list to count',
    check: async () => {
      const { neverOpen } = await titan.owner({ args: ['computer'] })

      return (neverOpen as string[]).length === 0
    },
  })
  agents = agentsAtWork({
    othrys,
    titan,
  });
  ({ computer } = await agents.start({ key: 'bookmarks' }))
})
afterEach(() => agents.endTurns())

const shows = async ({
  app,
  rows,
  elements,
  window = NAMED.window_id,
}: {
  app: string
  rows: string[]
  elements: Record<string, unknown>[]
  window?: number
}) => {
  driver.write({
    name: 'app',
    text: app,
  })
  await computer.tool({
    name: 'apps',
    args: { select: 1369 },
  })
  await computer.tool({
    name: 'window',
    args: window === NAMED.window_id ? { titled: NAMED.title } : { new: true },
  })
  driver.write({
    name: `window-${window}`,
    text: [
      `Current view 0 · window ${window}`,
      '- [0] AXWindow "News"',
      ...rows,
    ].join('\n'),
  })
  driver.write({
    name: 'elements',
    text: JSON.stringify(elements),
  })
}

const look = async ({ args }: { args?: Record<string, unknown> } = {}) => {
  const {
    text,
    result,
    isError,
  } = await computer.tool({
    name: 'computer',
    args,
  })

  return {
    text,
    isError,
    picture: (result?.content as {
      type: string
      data?: string
    }[]).find(({ type }) => type === 'image')?.data,
  }
}

for (const {
  whose,
  browser,
  window,
} of [
    {
      whose: 'a Chrome window of the owner',
      browser: CHROME,
      window: 40,
    },
    {
      whose: 'its own Chrome window',
      browser: CHROME,
      window: 50,
    },
    {
      whose: 'a Safari window of the owner',
      browser: SAFARI,
      window: 40,
    },
  ]) {
  test(
    `an agent gets no bookmark of ${whose}, in no kind of look`,
    async () => {
      rmSync(
        asked,
        { force: true },
      )
      await shows({
        ...browser,
        window,
      })
      await look()

      for (const args of [
        {},
        { query: 'payroll|bold' },
        { image_only: true },
      ]) {
        const seen = await look({ args })
        expect(seen).toMatchObject({
          isError: false,
          picture: PAINTED,
        })
        expect(seen.text).not.toContain(MARK)
      }

      const { text } = await look()
      expect(text).toContain('AXButton "Bold"')
      expect(readFileSync(
        asked,
        'utf8',
      )).toMatch(/^0\.15 0\.05 /)
      const row = browser.rows.findIndex(line => line.includes(MARK))
      const number = Number(/\[(\d+)\]/.exec(browser.rows[row])![1])
      const pressed = await computer.act({ actions: [{ click: { row: number } }] })
      expect(pressed).toMatchObject({ isError: true })
      expect(driver.steps()).toEqual([])
    },
  )
}

test(
  'when the bar cannot be painted over there is no picture, and the agent hears why',
  async () => {
    await shows(CHROME)
    painter({})
    const { elements } = CHROME

    for (const known of [
      elements,
      elements.map(element => ({
        ...element,
        frame: undefined,
      })),
    ]) {
      driver.write({
        name: 'elements',
        text: JSON.stringify(known),
      })
      const seen = await look()
      expect(seen).toMatchObject({
        picture: undefined,
        text: expect.stringContaining('This look has no picture'),
      })
      expect(seen.text).not.toContain(MARK)
      painter({ prints: PAINTED })
    }
  },
)

test(
  'the picture is painted over also when the driver cut the list before the bar',
  async () => {
    await shows({
      ...SAFARI,
      rows: [
        SAFARI.rows[0],
        SAFARI.rows[1],
        'Partial accessibility context: the list was cut',
        ...SAFARI.rows.slice(3),
      ],
    })
    const seen = await look()
    expect(seen).toMatchObject({
      isError: false,
      picture: PAINTED,
    })
    expect(seen.text).not.toContain(MARK)
  },
)

test(
  'a bookmark goes by its name when the page changed the numbers of the rows since the look',
  async () => {
    await shows({
      ...CHROME,
      rows: CHROME.rows.map(line => line.replace(
        /\[(\d+)\]/,
        (
          _,
          number: string,
        ) => `[${Number(number) + 1}]`,
      )),
    })
    const { text } = await look()
    expect(text).not.toContain(MARK)
    expect(text).toContain('AXButton "Bold"')
  },
)

test(
  'without a bar the picture stays as it is, also on a page with toolbars of its own',
  async () => {
    await shows({
      ...CHROME,
      rows: CHROME.rows.filter(line => !/Bookmarks|Payroll/.test(line)),
      elements: CHROME.elements.filter(({ title }) => title !== 'Bookmarks' && title !== MARK),
    })
    await look()
    const {
      text,
      picture,
    } = await look()
    expect(text).toContain('AXToolbar "Text"')
    expect(picture).toBeTruthy()
    expect(picture).not.toBe(PAINTED)
  },
)
