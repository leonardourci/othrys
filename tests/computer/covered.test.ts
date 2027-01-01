// Runs for: apps/server/computer
// Holds: that an agent's own window, once others cover it completely, comes back into sight behind a corner of theirs, and that no window of the owner is ever moved.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { agentsAtWork, fakeDriver, type askComputer } from '../setup/computer.ts'
import { startOthrys, until, type Othrys, type Titan } from '../setup/othrys.ts'

const SCREEN = {
  x: 0,
  y: 0,
  width: 1800,
  height: 1169,
}
const BELOW_MENU_BAR = {
  x: 0,
  y: 31,
  width: 1800,
  height: 1138,
}
const OWN_PLACE = {
  x: 200,
  y: 130,
  width: 1000,
  height: 800,
}
const OWN = {
  window_id: 50,
  title: 'New Tab',
  bounds: OWN_PLACE,
}
const COVER = {
  window_id: 90,
  title: 'Payroll of Acme',
  pid: 999,
  bounds: BELOW_MENU_BAR,
}
const NAMED = {
  window_id: 40,
  title: 'Garden of Ana',
  bounds: OWN_PLACE,
}

const standInFolder = process.env.PATH!.split(':')[0]
const osascript = join(
  standInFolder,
  'osascript',
)
const driver = fakeDriver()
let othrys: Othrys
let titan: Titan
let agents: ReturnType<typeof agentsAtWork>
let computer: ReturnType<typeof askComputer>

beforeAll(async () => {
  writeFileSync(
    osascript,
    `#!/bin/sh\necho '${JSON.stringify([SCREEN])}'\n`,
    { mode: 0o755 },
  )
  othrys = await startOthrys()
})
afterAll(() => rmSync(osascript))
beforeEach(async () => {
  driver.clear()
  driver.windows({ windows: [NAMED] })
  titan = await othrys.titan()
  agents = agentsAtWork({
    othrys,
    titan,
  });
  ({ computer } = await agents.start({ key: 'covered' }))
  await computer.tool({
    name: 'apps',
    args: { select: 1369 },
  })
})
afterEach(() => agents.endTurns())

const openOwn = () => computer.tool({
  name: 'window',
  args: { new: true },
})
const look = () => computer.tool({ name: 'computer' })
const moves = () => driver.hands().filter(({ name }) => name === 'set_window_frame')

test(
  'a window of the agent that others cover comes back behind a corner of theirs, at the size it had',
  async () => {
    await openOwn()
    driver.windows({
      windows: [
        OWN,
        COVER,
      ],
    })
    const seen = await look()
    expect(seen).toMatchObject({
      isError: false,
      pictures: 1,
    })
    expect(seen.text).not.toContain('Nobody can see')
    expect(moves()).toEqual([
      expect.objectContaining({
        window_id: OWN.window_id,
        x: 812,
        y: 31,
        width: 1000,
        height: 800,
      }),
    ])
    await look()
    expect(moves()).toHaveLength(1)
  },
)

for (const {
  what,
  query,
  action,
} of [
    {
      what: 'text for a field',
      action: {
        type: {
          row: 2,
          value: 'Ana',
        },
      },
    },
    {
      what: 'text for a field of a narrowed look',
      query: 'Name',
      action: {
        type: {
          row: 2,
          value: 'Ana',
        },
      },
    },
    {
      what: 'a key',
      action: { key: 'pagedown' },
    },
  ]) {
  test(
    `a step is sent though the window had to come back into sight for it: ${what}`,
    async () => {
      await openOwn()
      await computer.tool({
        name: 'computer',
        args: { query },
      })
      driver.windows({
        windows: [
          OWN,
          COVER,
        ],
      })
      await expect(computer.act({ actions: [action] })).resolves.toMatchObject({ isError: false })
      expect(moves()).toHaveLength(1)
      expect(driver.steps()).toEqual([expect.objectContaining({ action })])
    },
  )
}

test(
  'no step is sent after such a move when another control has the number the agent saw',
  async () => {
    await openOwn()
    await look()
    driver.windows({
      windows: [
        OWN,
        COVER,
      ],
    })
    driver.write({
      name: `window-${OWN.window_id}`,
      text: `Current view 0 · window ${OWN.window_id}\n- [0] AXWindow "New Tab"\n- [1] AXTextField "Address and search bar" = "news.example"\n- [2] AXTextField "Amount"`,
    })
    const heard = await computer.act({
      actions: [
        {
          type: {
            row: 2,
            value: 'Ana',
          },
        },
      ],
    })
    expect(heard).toMatchObject({
      isError: true,
      text: expect.stringContaining('Amount'),
    })
    expect(moves()).toHaveLength(1)
    expect(driver.steps()).toEqual([])
  },
)

test(
  'a press on a point is not sent after such a move, though the owner allowed it',
  async () => {
    const press = {
      click: {
        point: [
          10,
          10,
        ],
      },
    }
    await openOwn()
    await look()
    const { text } = await computer.act({ actions: [press] })
    await titan.owner({
      args: [
        'reply',
        'covered',
        '--text',
        'Yes, press that point in the window',
      ],
    })
    await until({
      what: 'the owner\'s words to count',
      check: async () => {
        const said = await computer.tool({
          name: 'owner_said',
          args: {
            press: /“(.+?)”/.exec(text)?.[1],
            quote: 'Yes, press that point in the window',
          },
        })

        return said.isError === false
      },
    })
    driver.windows({
      windows: [
        OWN,
        COVER,
      ],
    })
    await expect(computer.act({ actions: [press] })).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('Nothing was sent'),
    })
    expect(moves()).toHaveLength(1)
    expect(driver.steps()).toEqual([])
  },
)

test(
  'a window of the agent stays where it is while any bit of it is seen',
  async () => {
    await openOwn()
    driver.windows({
      windows: [
        OWN,
        {
          ...COVER,
          bounds: {
            ...BELOW_MENU_BAR,
            width: 1199,
          },
        },
      ],
    })
    await look()
    expect(moves()).toEqual([])
  },
)

test(
  'without a free corner nothing moves, and the agent hears why its page may be empty',
  async () => {
    await openOwn()
    driver.windows({
      windows: [
        OWN,
        COVER,
        {
          ...COVER,
          window_id: 91,
          bounds: {
            x: -60,
            y: -10,
            width: 2000,
            height: 1300,
          },
        },
      ],
    })
    await expect(look()).resolves.toMatchObject({ text: expect.stringContaining('Nobody can see this window') })
    expect(moves()).toEqual([])
  },
)

test(
  'an agent hears it too while its window is on another desktop',
  async () => {
    await openOwn()
    driver.windows({
      windows: [
        {
          ...OWN,
          is_on_screen: false,
        },
        COVER,
      ],
    })
    await expect(look()).resolves.toMatchObject({ text: expect.stringContaining('Nobody can see this window') })
    expect(moves()).toEqual([])
  },
)

test(
  'a window of the owner is never moved when an agent works in it, and the agent hears that it is covered',
  async () => {
    await computer.tool({
      name: 'window',
      args: { titled: NAMED.title },
    })
    driver.windows({
      windows: [
        NAMED,
        COVER,
      ],
    })
    await expect(look()).resolves.toMatchObject({
      isError: false,
      text: expect.stringContaining('Nobody can see this window'),
    })
    expect(moves()).toEqual([])
  },
)
