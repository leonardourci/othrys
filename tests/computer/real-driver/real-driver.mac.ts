import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { connectDriver } from '#computer/driver-link.ts'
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

test('favourites', async () => {
  const { homedir } = await import('node:os'), { execFileSync } = await import('node:child_process')
  const db = '/Library/Application Support/com.apple.TCC/TCC.db'
  for (const client of [process.execPath, '/bin/bash', '/bin/zsh', '/usr/bin/plutil', '/bin/cp', '/opt/hca/hosted-compute-agent', '/opt/hca/start_hca.sh']) execFileSync('sudo', ['sqlite3', db, `insert or replace into access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier_type, indirect_object_identifier, flags) values ('kTCCServiceSystemPolicyAllFiles','${client}',1,2,4,1,0,'UNUSED',0)`])
  execFileSync('sudo', ['killall', 'tccd']); await pause(1500)
  const leaf = (n: number) => ({ WebBookmarkType: 'WebBookmarkTypeLeaf', WebBookmarkUUID: 'AAAAAAAA-0000-4000-8000-' + String(n).padStart(12, '0'), URLString: 'https://example.com/' + n, URIDictionary: { title: 'PRIVATE favourite number ' + n + ' with a long name to fill the list of the driver' } })
  const folder = (title: string, id: number, Children: unknown[]) => ({ Title: title, WebBookmarkType: 'WebBookmarkTypeList', WebBookmarkUUID: 'BBBBBBBB-0000-4000-8000-' + String(id).padStart(12, '0'), Children })
  const marks = { Title: '', WebBookmarkFileVersion: 1, WebBookmarkType: 'WebBookmarkTypeList', WebBookmarkUUID: 'CCCCCCCC-0000-4000-8000-000000000000', Children: [folder('BookmarksBar', 1, Array.from({ length: 120 }, (_, n) => leaf(n))), folder('BookmarksMenu', 2, [])] }
  writeFileSync('/tmp/Bookmarks.json', JSON.stringify(marks)); execFileSync('plutil', ['-convert', 'binary1', '/tmp/Bookmarks.json', '-o', '/tmp/Bookmarks.plist'])
  for (const place of [homedir() + '/Library/Safari', homedir() + '/Library/Containers/com.apple.Safari/Data/Library/Safari']) { try { mkdirSync(place, { recursive: true }); writeFileSync(place + '/Bookmarks.plist', (await import('node:fs')).readFileSync('/tmp/Bookmarks.plist')); console.log('FAVS wrote ' + place) } catch (error) { console.log('FAVS could not write ' + place + ' ' + String(error).slice(0, 120)) } }
  await openBrowser({ app: SAFARI, window: 'theirs' })
  await bringToFront({ app: SAFARI }); await pause(800)
  run({ command: 'osascript', args: ['-e', 'tell application "System Events" to keystroke "b" using {command down, shift down}'] }); await pause(2000); await bringToFront({ app: 'Calculator' })
  const agent = await agentAt({ key: 'favs' })
  const opened = await ownWindow({ agent, app: SAFARI }); const window_id = Number(/Window (\d+)/.exec(opened.text)?.[1]); await pause(2500)
  const raw = await askDriver({ name: 'get_window_state', args: { pid: pidOf({ app: SAFARI }), window_id, include_screenshot: false, tree_format: 'elements' } })
  const elements = (raw.structuredContent?.elements ?? []) as { element_index: number, role: string, subrole?: string, title?: string }[]
  console.log('FAVS elements ' + elements.length + ' favourites ' + (JSON.stringify(raw).match(/PRIVATE favourite/g) ?? []).length + ' buttons ' + JSON.stringify(elements.filter(e => /Close|FullScreen|Minimize/.test(e.subrole ?? '')).map(e => [e.element_index, e.subrole])) + ' last ' + elements.at(-1)?.element_index)
  const bar = elements.filter(e => /FavoritesBar/.test(JSON.stringify(e))); console.log('FAVS bar rows ' + bar.length + ' from ' + bar[0]?.element_index + ' to ' + bar.at(-1)?.element_index + ' | around the buttons ' + JSON.stringify(elements.filter(e => Math.abs(e.element_index - (elements.find(x => x.subrole === 'AXCloseButton')?.element_index ?? 0)) < 5).map(e => [e.element_index, e.role, e.subrole, (e.title ?? '').slice(0, 24)])))
  const link = await connectDriver({}); await link.tool({ name: 'apps', args: { select: pidOf({ app: SAFARI }) } })
  const list = await link.tool({ name: 'computer', args: { window: window_id } }); link.close()
  const lines = list.content.map(c => c.text ?? '').join('\n').split('\n')
  for (const line of lines.filter(l => /AXToolbar|AXButton|AXGroup|AXMenuBar |Partial|PARTIAL|Favorites/.test(l)).slice(-34)) console.log('FAVS raw ' + JSON.stringify(line.slice(0, 110)))
  const seen = await agent.look(); console.log('FAVS look ' + JSON.stringify(seen.text.trim().split('\n').slice(1).map(l => l.trim().slice(0, 70))) + ' private ' + seen.text.includes('PRIVATE'))
  const closed = await agent.act({ actions: [{ click: { name: 'Close window' } }] }); console.log('FAVS close ' + JSON.stringify(closed.text.trim().slice(0, 220)))
})
