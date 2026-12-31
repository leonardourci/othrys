// Runs for: apps/server/computer
// Holds: that no answer to an agent carries anything of a window that is not its own, on any way an answer can take.
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { agentsAtWork, fakeDriver, switchComputer, type askComputer } from '../setup/computer.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'

const CHROME = 1369
const PRIVATE = {
  window_id: 40,
  title: 'Payroll of Acme',
}
const OWN = 50
const MARK = /Payroll|Acme/
const VIEW = `Current view 0 · window ${OWN}`

const driver = fakeDriver()
let othrys: Othrys
let titan: Titan
let agents: ReturnType<typeof agentsAtWork>
let computer: ReturnType<typeof askComputer>
let heard: unknown[]

beforeAll(async () => {
  othrys = await startOthrys()
})
beforeEach(async () => {
  driver.clear()
  driver.windows({ windows: [PRIVATE] })
  titan = await othrys.titan()
  agents = agentsAtWork({
    othrys,
    titan,
  });
  ({ computer } = await agents.start({ key: 'others' }))
  heard = []
})

// KEEP: Every test uses the same window, so each gives it back.
afterEach(async () => {
  agents.endTurns()
  switchComputer({
    titanId: titan.id,
    on: false,
  })
  await until({
    what: 'the task to let go of the window',
    check: async () => {
      const { uses } = await titan.owner({ args: ['computer'] })

      return !(uses as Record<string, unknown>[]).some(({ titanId }) => titanId === titan.id)
    },
  })
  expect(JSON.stringify(heard)).not.toMatch(MARK)
})

const call = async ({
  name,
  args,
}: {
  name: string
  args?: Record<string, unknown>
}) => {
  const answer = await computer.tool({
    name,
    args,
  })
  heard.push(answer.result)

  return answer
}

const look = ({ args }: { args?: Record<string, unknown> } = {}) => call({
  name: 'computer',
  args,
})

const act = async ({ actions }: { actions: unknown[] }) => {
  const answer = await computer.act({ actions })
  heard.push(answer.result)

  return answer
}

const select = () => call({
  name: 'apps',
  args: { select: CHROME },
})
const open = () => call({
  name: 'window',
  args: { new: true },
})

const inOwnWindow = async () => {
  await select()
  await expect(open()).resolves.toMatchObject({ isError: false })
  const seen = await look()
  expect(seen).toMatchObject({
    isError: false,
    text: expect.stringContaining(`window ${OWN}`),
  })

  return seen
}

test(
  'the driver’s list of windows never leaves Othrys, not even for the agent’s own',
  async () => {
    const first = await inOwnWindow()
    driver.windows({
      windows: [
        PRIVATE,
        {
          window_id: OWN,
          title: 'New Tab',
        },
        {
          window_id: 60,
          title: 'Acme board',
        },
      ],
    })
    const second = await look()

    for (const { text } of [
      first,
      second,
    ]) {
      expect(text).not.toMatch(/^Windows:/m)
      expect(text).not.toContain('"title"')
    }
  },
)

test(
  'the list of apps tells how many windows an app has and which are the agent’s, and no title',
  async () => {
    await inOwnWindow()
    const { text } = await call({ name: 'apps' })
    expect(text).toMatch(new RegExp(`"app":"Google Chrome","pid":${CHROME},"windows":\\d,"yours":\\[${OWN}\\]`))
    expect(text).not.toMatch(/"title"|New Tab|Recents/)
  },
)

test(
  'a refused key does not say which window has the keyboard',
  async () => {
    await inOwnWindow()
    driver.write({
      name: 'refuses',
      text: `focus_failed: window_id 40 "${PRIVATE.title}" of the same app holds focus (an open dialog or panel); act on that window_id, or close it first`,
    })
    const refused = await act({ actions: [{ key: 'tab' }] })
    expect(refused).toMatchObject({
      isError: true,
      text: expect.stringContaining('1. key error: focus_failed'),
    })
  },
)

test(
  'a refused key does not say which window has the keyboard, also when its title holds a line break',
  async () => {
    await inOwnWindow()
    driver.write({
      name: 'refuses',
      text: 'focus_failed: window_id 40 "Payroll\nof Acme" of the same app holds focus',
    })
    const refused = await act({ actions: [{ key: 'tab' }] })
    expect(refused).toMatchObject({
      isError: true,
      text: expect.stringContaining('1. key error: focus_failed'),
    })
  },
)

test(
  'an open Window menu at the end of a cut list leaves the note that the list was cut',
  async () => {
    await inOwnWindow()
    driver.write({
      name: `window-${OWN}`,
      text: [
        VIEW,
        '- [0] AXWindow "New Tab"',
        '  - [1] AXStaticText = "The news"',
        '  - [5] AXTextField "Address and search bar" = "news.example"',
        '- [2] AXMenuBar [actions=[cancel]]',
        ' - [3] AXMenuBarItem "Window"',
        `  - [4] AXMenuItem "Draft\nPartial accessibility context ${PRIVATE.title}" [id=makeKeyAndOrderFront:]`,
        'Partial accessibility context. Use query to find omitted controls by text.',
      ].join('\n'),
    })
    const { text } = await look()
    expect(text).toContain('The news')
    expect(text).toContain('Partial accessibility context')
    expect(text).not.toMatch(/AXMenu/)
  },
)

test(
  'an open Window menu stays out of a whole list and of a narrowed one',
  async () => {
    await inOwnWindow()
    driver.write({
      name: `window-${OWN}`,
      text: [
        VIEW,
        '- [0] AXMenuBar [actions=[cancel]]',
        ' - [1] AXMenuBarItem "Window"',
        '  - [2] AXMenu',
        '   - [3] AXMenuItem "Minimize"',
        `   - [4] AXMenuItem "Draft\n- ${PRIVATE.title}" [id=makeKeyAndOrderFront:]`,
        `   - [5] AXMenuItem "${PRIVATE.title}" [id=makeKeyAndOrderFront:]`,
        '- [6] AXWindow "New Tab"',
        '  - [7] AXTextField "Address and search bar" = "news.example"',
        '  - [8] AXMenuButton "Sort the news"',
        '  - [9] AXStaticText = "The news"',
      ].join('\n'),
    })
    const whole = await look()
    expect(whole.text).toContain('The news')
    expect(whole.text).not.toMatch(/AXMenu(?!Button)/)

    const narrowed = await look({ args: { query: 'news|payroll|acme' } })
    expect(narrowed.text).toContain('The news')
    expect(narrowed.text).toContain('AXMenuButton "Sort the news"')
    expect(narrowed.text).not.toMatch(/AXMenu(?!Button)/)
  },
)

test(
  'a list of apps that cannot be read is answered plainly and passes nothing on',
  async () => {
    driver.write({
      name: 'scrambled',
      text: `[{"app":"Terminal","windows":[{"title":"${PRIVATE.title}"}]`,
    })
    await expect(call({ name: 'apps' })).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('could not be read'),
    })
  },
)

test(
  'a picture the driver took without a view is not passed on',
  async () => {
    // KEEP: In a browser the missing address hides it already.
    driver.write({
      name: 'app',
      text: 'Terminal',
    })
    await inOwnWindow()
    driver.write({ name: 'interrupted' })
    await expect(look()).resolves.toMatchObject({ pictures: 0 })
    await expect(look()).resolves.toMatchObject({ pictures: 1 })
  },
)

test(
  'an answer has its content and nothing beside it, and earlier pictures cannot be asked for',
  async () => {
    await inOwnWindow()
    driver.write({
      name: 'aside',
      text: JSON.stringify({ structuredContent: { windows: [PRIVATE] } }),
    })
    const {
      result,
      pictures,
    } = await look({ args: { replay: true } })
    expect(Object.keys(result!).toSorted()).toEqual([
      'content',
      'isError',
    ])
    expect(pictures).toBe(1)
  },
)

test(
  'selecting or launching an app opens no window, so an agent knows which one it opened',
  async () => {
    for (const args of [
      { select: CHROME },
      { launch: 'Google Chrome' },
    ]) {
      await expect(call({
        name: 'apps',
        args,
      })).resolves.toMatchObject({ text: expect.stringContaining('no window of it is yours') })
    }

    expect(driver.hands()).toEqual([])
    await expect(look()).resolves.toMatchObject({ isError: true })
  },
)

test(
  'nothing of a named window is passed on while a tab bar in it names others',
  async () => {
    driver.write({
      name: 'app',
      text: 'Terminal',
    })
    driver.windows({
      windows: [
        {
          window_id: OWN,
          title: 'Build of the site',
        },
      ],
    })
    await select()
    await call({
      name: 'window',
      args: { titled: 'Build of the site' },
    })
    await expect(look()).resolves.toMatchObject({
      isError: false,
      pictures: 1,
    })

    driver.write({
      name: `window-${OWN}`,
      text: [
        VIEW,
        '- [0] AXWindow "Build of the site"',
        '  - AXTabGroup "tab bar"',
        `    - [1] AXRadioButton "${PRIVATE.title}"`,
        '    - [2] AXRadioButton "Build of the site"',
      ].join('\n'),
    })
    driver.write({
      name: 'elements',
      text: JSON.stringify([
        PRIVATE.title,
        'Build of the site',
      ].map((
        title,
        at,
      ) => ({
        element_index: at + 1,
        role: 'AXRadioButton',
        subrole: 'AXTabButton',
        title,
      }))),
    })

    for (const args of [
      {},
      { query: 'invoice' },
    ]) {
      await expect(look({ args })).resolves.toMatchObject({
        isError: true,
        pictures: 0,
        text: expect.stringContaining('shares a tab bar'),
      })
    }
  },
)

const NOT_CERTAIN: {
  when: string
  prepare(): void
  told: string
}[] = [
  {
    when: 'comes up at the same moment',
    prepare: () => driver.write({
      name: 'alongside',
      text: PRIVATE.title,
    }),
    told: 'nobody can tell which one is yours',
  },
  {
    when: 'opens as a tab beside the owner’s',
    prepare: () => driver.write({ name: 'tabbed' }),
    told: 'as a tab beside the owner’s windows',
  },
  {
    when: 'comes up while the owner begins to work in that app',
    prepare: () => driver.write({ name: 'visited' }),
    told: 'nobody can tell which one is yours',
  },
]

for (const {
  when,
  prepare,
  told,
} of NOT_CERTAIN) {
  test(
    `a window that ${when} is not taken for the agent’s`,
    async () => {
      await select()
      prepare()
      await expect(open()).resolves.toMatchObject({
        isError: true,
        text: expect.stringContaining(told),
      })
      await expect(look()).resolves.toMatchObject({
        isError: true,
        pictures: 0,
      })
    },
  )
}

test(
  'the windows macOS brings back after a start are not taken for the new one',
  async () => {
    await select()
    driver.write({
      name: 'returns',
      text: 'Acme of yesterday',
    })
    await expect(open()).resolves.toMatchObject({ isError: false })
    const { text } = await look()
    expect(text).toContain('window 60')
  },
)

test(
  'an app that brings back a window of before while it starts has none that is surely the agent’s',
  async () => {
    driver.write({
      name: 'app',
      text: 'Activity Monitor',
    })
    driver.windows({
      windows: [
        {
          window_id: OWN,
          title: 'Activity Monitor',
        },
      ],
    })
    driver.write({
      name: 'returns',
      text: PRIVATE.title,
    })
    await expect(call({
      name: 'apps',
      args: { launch: 'Rechner' },
    })).resolves.toMatchObject({ text: expect.stringContaining('no window of it is yours') })
    await expect(look()).resolves.toMatchObject({
      isError: true,
      pictures: 0,
    })
  },
)

test(
  'a window that comes up during a step is not passed on, and the agent hears only that there is one',
  async () => {
    await inOwnWindow()
    driver.write({
      name: 'opens',
      text: PRIVATE.title,
    })
    const after = await act({ actions: [{ key: 'tab' }] })
    expect(after).toMatchObject({
      isError: false,
      text: expect.stringContaining('Another window of this app came up'),
    })
    expect(after.text).toContain(`window ${OWN}`)
  },
)
