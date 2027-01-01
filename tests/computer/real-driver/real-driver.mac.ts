import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { agentsAtWork, type Heard } from '../../setup/computer.ts'
import { startOthrys, until, type Titan } from '../../setup/othrys.ts'
import { appInFront, askDriver, bringToFront, CHROME, closePages, COVER, coverAll, EDGE, giveBookmark, openBrowser, openPages, pageAt, pidOf, PRIVATE, quit, run, SAFARI, supportFile, told, typeForAWhile } from './person.ts'

const PICTURES = process.env.REAL_DRIVER_PICTURES ?? '/tmp/real-driver-pictures'
const PERSONS_APP = 'Calculator'
const DRIVER_COMES_MS = 90_000
const SWITCHES_COUNT_MS = 30_000
const IDLE_MS = 3_500
const TYPING_BEGINS_MS = 500
const SCREEN_NAME_LENGTH = 40
const OWN_SIZE = [
  800,
  500,
]
// KEEP: A window still shows behind a round corner of the one in front, and through the Dock.
const OFF_THE_CORNERS = {
  x: 150,
  y: 130,
  width: 700,
  height: 450,
}
const ADDRESS_FIELD = /\[(\d+)\] AX(?:TextField|ComboBox)[^\n]*(?:Address and|smart search)/
let titan: Titan
let agents: ReturnType<typeof agentsAtWork>

const allowDriver = async () => {
  for (let tries = 0; tries < 3; tries++) {
    run({
      command: 'bash',
      args: [
        join(
          import.meta.dirname,
          'allow-driver.sh',
        ),
        run({
          command: 'find',
          args: [
            join(
              process.env.OTHRYS_HOME!,
              'computer',
            ),
            '-name',
            'CuaDriver.app',
          ],
        }),
      ],
    })
    const isReady = await until({
      what: 'both switches to count',
      check: async () => (await titan.owner({ args: ['computer'] })).state === 'ready',
      timeoutMs: SWITCHES_COUNT_MS,
    }).catch(() => false)

    if (isReady) {
      return
    }

    for (const turn of [
      '--off',
      '--on',
    ]) {
      await titan.owner({
        args: [
          'computer',
          turn,
        ],
      })
    }
  }

  throw new Error('This Mac did not give the driver its two permissions. Start the workflow again.')
}

beforeAll(async () => {
  await openPages()
  mkdirSync(
    PICTURES,
    { recursive: true },
  )
  giveBookmark()

  for (const browser of [
    'Google/Chrome',
    EDGE,
  ]) {
    supportFile({
      browser,
      name: 'First Run',
      text: '',
    })
  }

  const othrys = await startOthrys()
  titan = await othrys.titan()
  await titan.owner({
    args: [
      'computer',
      '--on',
    ],
  })
  await until({
    what: 'the driver to ask for its two switches',
    check: async () => (await titan.owner({ args: ['computer'] })).state === 'asking',
    timeoutMs: DRIVER_COMES_MS,
  })
  await allowDriver()
  agents = agentsAtWork({
    othrys,
    titan,
  })
})
afterEach(({ task }) => {
  const testName = task.name.replaceAll(
    /\W+/g,
    '-',
  )
  run({
    command: 'screencapture',
    args: [
      '-x',
      join(
        PICTURES,
        `screen-${testName.slice(
          0,
          SCREEN_NAME_LENGTH,
        )}.jpg`,
      ),
    ],
  })
})
afterAll(() => {
  agents.endTurns()
  closePages()
})

const agentAt = async ({ key }: { key: string }) => {
  const { computer } = await agents.start({ key })
  const texts: string[] = []
  let pictures = 0

  const hear = ({ heard }: { heard: Heard }) => {
    texts.push(heard.text)
    appendFileSync(
      join(
        PICTURES,
        `${key}.txt`,
      ),
      `${heard.text}\n\n`,
    )

    for (const { data = '' } of heard.result.content.filter(({ type }) => type === 'image')) {
      writeFileSync(
        join(
          PICTURES,
          `${key}-${++pictures}.jpg`,
        ),
        Buffer.from(
          data,
          'base64',
        ),
      )
    }

    return heard
  }

  const look = async () => hear({ heard: await computer.tool({ name: 'computer' }) })

  const act = async ({ actions }: { actions: unknown[] }) => hear({
    heard: await computer.act({ actions }),
  })

  return {
    texts,
    look,
    act,
    select: async ({ app }: { app: string }) => hear({
      heard: await computer.tool({
        name: 'apps',
        args: { select: pidOf({ app }) },
      }),
    }),
    window: async ({ ...args }: Record<string, unknown>) => hear({
      heard: await computer.tool({
        name: 'window',
        args,
      }),
    }),
    goTo: async ({ window }: { window: string }) => {
      const field = ADDRESS_FIELD.exec((await look()).text)?.[1]

      return act({
        actions: [
          {
            type: {
              row: Number(field),
              value: pageAt({ window }),
            },
          },
          { key: 'enter' },
        ],
      })
    },
  }
}

type Agent = Awaited<ReturnType<typeof agentAt>>

// KEEP: A browser may drop a key it gets in the background, and Edge comes to the front by itself when it starts. Othrys then tells the agent to try again, so this one does, with the person back in their own app.
const ownWindow = ({
  agent,
  app,
  profile,
}: {
  agent: Agent
  app: string
  profile?: string
}) => until({
  what: 'a window of the agent\'s own',
  check: async () => {
    await bringToFront({ app: PERSONS_APP })
    await agent.select({ app })
    const opened = await agent.window({
      new: true,
      profile,
    })

    return opened.text.includes('is new and yours') && opened
  },
})

test.skip.each([
  { app: CHROME },
  { app: EDGE },
  { app: SAFARI },
])(
  '$app: an agent works in a window of its own, behind the others, and gets nothing of the rest',
  async ({ app }) => {
    const window = `own-${app.split(' ').at(-1)}`
    const own = () => told.filter(said => said.window === window)
    await openBrowser({
      app,
      window: PRIVATE,
    })
    const agent = await agentAt({ key: window.toLowerCase() })
    const opened = await ownWindow({
      agent,
      app,
    })
    const ownIds = {
      pid: pidOf({ app }),
      window_id: Number(/Window (\d+)/.exec(opened.text)?.[1]),
    }
    expect(appInFront()).toBe(PERSONS_APP)
    await expect(agent.look()).resolves.toMatchObject({ pictures: 0 })

    await until({
      what: `the agent to get to ${window}`,
      check: async () => (await agent.goTo({ window })).text.includes(`AXWindow "${window}`),
    })
    await expect(agent.look()).resolves.toMatchObject({
      isError: false,
      pictures: 1,
      text: expect.stringContaining(window),
    })

    await until({
      what: 'the page to get the name',
      check: async () => {
        await agent.act({
          actions: [
            {
              type: {
                name: 'Guest name',
                value: 'Ana',
              },
            },
          ],
        })
        await agent.act({ actions: [{ click: { name: 'Check table' } }] })

        return own().some(({ name }) => name === 'Ana')
      },
    })
    await expect(agent.act({
      actions: [
        {
          type: {
            name: 'Password',
            value: 'secret',
          },
        },
      ],
    })).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('the owner\'s to fill in'),
    })

    if (app === CHROME) {
      const seen = await askDriver({
        name: 'get_window_state',
        args: {
          ...ownIds,
          include_screenshot: false,
          tree_format: 'elements',
        },
      })
      expect(JSON.stringify(seen)).toContain(`${PRIVATE} bookmark`)
    }

    await expect(agent.window({ size: OWN_SIZE })).resolves.not.toMatchObject({ isError: true })
    await askDriver({
      name: 'set_window_frame',
      args: {
        ...ownIds,
        ...OFF_THE_CORNERS,
      },
    })
    await coverAll({ name: window })
    await until({
      what: 'the browser to stop drawing the covered page',
      check: () => own().findLast(({ isDrawn }) => isDrawn !== undefined)?.isDrawn === false,
    })
    await agent.look()
    await until({
      what: 'the covered page to be drawn again',
      check: () => own().findLast(({ isDrawn }) => isDrawn !== undefined)?.isDrawn,
    })
    expect(appInFront()).toBe(COVER)

    // KEEP: Safari needs a second press while a form has text nobody sent.
    await until({
      what: 'the window to close',
      check: async () => {
        await agent.look()
        const { text } = await agent.act({ actions: [{ click: { name: 'Close window' } }] })

        return text === 'Your window is closed.'
      },
    })
    await expect(agent.look()).resolves.toMatchObject({ isError: true })
    expect(agent.texts.join('\n')).not.toContain(PRIVATE)
  },
)

test.skip(
  'the first window of a named profile opens in it, once nobody types, and the app in front comes back',
  async () => {
    await openBrowser({
      app: CHROME,
      window: 'second',
      profile: 'Profile 1',
    })
    await quit({ app: CHROME })
    await openBrowser({
      app: CHROME,
      window: 'first',
    })
    const agent = await agentAt({ key: 'profiles' })
    await bringToFront({ app: PERSONS_APP })
    await agent.select({ app: CHROME })
    const { text: list } = await agent.window({ new: true })
    const second = /has these profiles: [^,]+, (.+?)\. Name one/.exec(list)?.[1]
    expect(second).toBeDefined()

    const typing = typeForAWhile()
    await pause(TYPING_BEGINS_MS)
    await expect(agent.window({
      new: true,
      profile: second,
    })).resolves.toMatchObject({
      isError: true,
      text: expect.stringContaining('Try again in a moment'),
    })
    await typing
    await pause(IDLE_MS)

    await ownWindow({
      agent,
      app: CHROME,
      profile: second,
    })
    expect(appInFront()).toBe(PERSONS_APP)
    await until({
      what: `a page in ${second}`,
      check: async () => (await agent.goTo({ window: 'named' })).text.includes(`"named - ${CHROME} - ${second}"`),
    })
  },
)

test('clicks', async () => {
  const app = SAFARI
  await openBrowser({ app, window: 'theirs' })
  let n = 0
  const cases: Record<string, string[]> = {
    'start page: click type enter': ['CTE'],
    'page: type enter': ['page', 'TE'],
    'page: click type enter': ['page', 'CTE', 'CTE', 'TE'],
    'page: click, then type enter': ['page', 'C', 'TE', 'TE'],
    'page: click type enter, escape, type enter': ['page', 'CTE', 'esc', 'TE', 'TE'],
    'page: click type enter, close': ['page', 'CTE', 'close'],
    'page: click, close': ['page', 'C', 'close'],
  }
  for (const round of [1, 2]) for (const [name, steps] of Object.entries(cases)) {
    await bringToFront({ app: 'Calculator' }); await pause(500)
    const agent = await agentAt({ key: 'c' + ++n })
    await ownWindow({ agent, app }); await agent.look()
    for (const step of steps) {
      n++; const window = 'p' + n
      if (step === 'page') { await until({ what: 'page', check: async () => (await agent.goTo({ window })).text.includes('Guest name') }); continue }
      let list = (await agent.look()).text; const row = Number(ADDRESS_FIELD.exec(list)?.[1] ?? /\[(\d+)\] AX(?:TextField|ComboBox)/.exec(list)?.[1])
      const click = { click: { row } }, type = { type: { row, value: pageAt({ window }) } }, enter = { key: 'enter' }
      const heard = await agent.act({ actions: { CTE: [click, type, enter], TE: [type, enter], C: [click], esc: [{ key: 'escape' }], close: [{ click: { name: 'Close window' } }] }[step]! }); await pause(1000)
      const said = heard.text.split('\n').filter(l => /^\d+\.|Stopped|Nothing|closed|error|No actions|names no page/.test(l)).join(' ¦ ').slice(0, 260)
      const field = heard.text.split('\n').find(l => /AX(?:TextField|ComboBox)/.test(l) && /ddress|smart/.test(l))?.trim().slice(0, 150)
      console.log('CLICK ' + [app, round, name, step, 'there ' + told.some(t => t.window === window), 'error ' + heard.isError, 'close listed ' + /"Close window"/.test(heard.text), JSON.stringify(said), field].join(' | '))
      if (step === 'CTE' && told.some(t => t.window === window)) break
    }
  }
}, 1_050_000)
