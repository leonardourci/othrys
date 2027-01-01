import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { text } from 'node:stream/consumers'
import { setTimeout as pause } from 'node:timers/promises'
import { expect } from 'vitest'
import { connectDriver } from '#computer/driver-link.ts'
import { until } from '../../setup/until.ts'

if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'darwin') {
  throw new Error('This drives the windows of the computer it runs on. Start it on a throwaway Mac: gh workflow run real-driver.yml --ref <branch>')
}

interface Told {
  window: string
  isDrawn?: boolean
  name?: string
  password?: string
}

export const CHROME = 'Google Chrome'
export const EDGE = 'Microsoft Edge'
export const SAFARI = 'Safari'
export const COVER = 'TextEdit'
// KEEP: Everything of the person at this Mac has this word in its name, so an answer that holds it gave something away.
export const PRIVATE = 'PRIVATE'
const BROWSER_OPENS_MS = 60_000
const WINDOWS_COME_MS = 4_000
const KEYS = 200

export const told: Told[] = []
const pageFile = join(
  import.meta.dirname,
  'page.html',
)

// KEEP: A window that closes can cut off what its page is just telling.
const toldBy = async ({ request }: { request: IncomingMessage }): Promise<Told[]> => {
  try {
    return [JSON.parse(await text(request)) as Told]
  } catch (error) {
    if (!request.complete) {
      return []
    }

    throw error
  }
}

const pages = createServer(async (
  request,
  response,
) => {
  if (request.method === 'POST') {
    told.push(...await toldBy({ request }))
    response.end()

    return
  }

  response.setHeader(
    'content-type',
    'text/html',
  )
  response.end(readFileSync(pageFile))
})

export async function openPages(): Promise<void> {
  await new Promise<void>(done => pages.listen(
    0,
    '127.0.0.1',
    done,
  ))
}

export const closePages = () => pages.close()

export const run = ({
  command,
  args,
}: {
  command: string
  args: string[]
}) => execFileSync(
  command,
  args,
  {
    encoding: 'utf8',
    timeout: 30_000,
  },
).trim()

const script = ({ source }: { source: string }) => run({
  command: 'osascript',
  args: [
    '-l',
    'JavaScript',
    '-e',
    source,
  ],
})

export const appInFront = () => script({ source: 'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.localizedName.js' })

export const pidOf = ({ app }: { app: string }) => Number(script({ source: `ObjC.import("AppKit"); const found = $.NSWorkspace.sharedWorkspace.runningApplications.js.find(app => app.localizedName.js === ${JSON.stringify(app)}); found ? found.processIdentifier : 0` }))

// KEEP: Asked more than once, since the driver may give the front back to the app that had it before an agent's last step.
export const bringToFront = ({ app }: { app: string }) => expect.poll(
  () => {
    run({
      command: 'open',
      args: [
        '-a',
        app,
      ],
    })

    return appInFront()
  },
  {
    interval: 1_000,
    timeout: 20_000,
  },
).toBe(app)

export const pageAt = ({ window }: { window: string }) => {
  const { port } = pages.address() as AddressInfo

  return `http://localhost:${port}/?window=${window}`
}

export const openBrowser = async ({
  app,
  window,
  profile = 'Default',
}: {
  app: string
  window: string
  profile?: string
}) => {
  const before = told.length
  const url = pageAt({ window })

  if (app === SAFARI) {
    run({
      command: 'open',
      args: [
        '-g',
        '-a',
        app,
        url,
      ],
    })
  } else {
    spawn(
      `/Applications/${app}.app/Contents/MacOS/${app}`,
      [
        '--no-first-run',
        '--no-default-browser-check',
        '--use-mock-keychain',
        `--profile-directory=${profile}`,
        '--new-window',
        url,
      ],
      {
        detached: true,
        stdio: 'ignore',
      },
    ).unref()
  }

  await until({
    what: `${window} in ${app}`,
    check: () => told.slice(before).some(said => said.window === window),
    timeoutMs: BROWSER_OPENS_MS,
  })
  await pause(WINDOWS_COME_MS)
}

// KEEP: A browser that was killed opens a window of its own about that the next time.
export const quit = async ({ app }: { app: string }) => {
  const pid = pidOf({ app })
  script({ source: `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).terminate` })
  await until({
    what: `${app} to quit`,
    check: () => pidOf({ app }) === 0,
  })
}

export const supportFile = ({
  browser,
  name,
  text: content,
}: {
  browser: string
  name: string
  text: string
}) => {
  const file = join(
    homedir(),
    'Library/Application Support',
    browser,
    name,
  )
  mkdirSync(
    dirname(file),
    { recursive: true },
  )
  writeFileSync(
    file,
    content,
  )
}

const bookmarkFolder = ({
  id,
  guid,
  children = [],
}: {
  id: string
  guid: string
  children?: unknown[]
}) => ({
  id,
  guid,
  children,
  name: id,
  type: 'folder',
  date_added: '1',
})

export const giveBookmark = () => {
  supportFile({
    browser: 'Google/Chrome',
    name: 'Default/Bookmarks',
    text: JSON.stringify({
      version: 1,
      checksum: '',
      roots: {
        bookmark_bar: bookmarkFolder({
          id: '1',
          guid: '0bc5d13f-2cba-5d74-951f-3f233fe6c908',
          children: [
            {
              id: '5',
              guid: '11111111-1111-4111-8111-111111111111',
              date_added: '1',
              name: `${PRIVATE} bookmark`,
              type: 'url',
              url: 'https://example.com',
            },
          ],
        }),
        other: bookmarkFolder({
          id: '2',
          guid: '82b081ec-3dd3-529c-8475-ab6c344590dd',
        }),
        synced: bookmarkFolder({
          id: '3',
          guid: '4cf2e351-0e85-532b-bb37-df045d8f8d0f',
        }),
      },
    }),
  })
  supportFile({
    browser: 'Google/Chrome',
    name: 'Default/Preferences',
    text: JSON.stringify({ bookmark_bar: { show_on_all_tabs: true } }),
  })
}

export const askDriver = async ({
  name,
  args,
}: {
  name: string
  args: Record<string, unknown>
}) => {
  const link = await connectDriver({})

  try {
    return await link.tool({
      name,
      args,
    })
  } finally {
    link.close()
  }
}

// KEEP: A document that is open already does not come to the front again, so each cover is a new one.
export const coverAll = async ({ name }: { name: string }) => {
  const file = `/tmp/cover-${name}.txt`
  writeFileSync(
    file,
    name,
  )
  run({
    command: 'open',
    args: [
      '-a',
      COVER,
      file,
    ],
  })
  await bringToFront({ app: COVER })
  const pid = pidOf({ app: COVER })
  const cover = await until({
    what: `the window of ${file}`,
    check: async () => {
      const { structuredContent } = await askDriver({
        name: 'list_windows',
        args: { pid },
      })
      const windows = structuredContent?.windows as {
        window_id: number
        title: string
      }[]

      return windows.find(({ title }) => title.includes(name))
    },
  })
  await askDriver({
    name: 'set_window_frame',
    args: {
      pid,
      window_id: cover.window_id,
      x: 0,
      y: 25,
      width: 3_000,
      height: 2_000,
    },
  })
}

export const typeForAWhile = () => {
  const keys = spawn(
    'osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      `ObjC.import("CoreGraphics"); for (let key = 0; key < ${KEYS}; key++) { for (const isDown of [true, false]) $.CGEventPost(0, $.CGEventCreateKeyboardEvent($(), 29, isDown)); delay(0.02) }`,
    ],
  )

  return new Promise<void>(done => keys.on(
    'close',
    () => done(),
  ))
}
