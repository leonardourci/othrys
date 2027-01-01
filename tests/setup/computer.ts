import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSession } from './agents.ts'
import type { Othrys, Titan } from './othrys.ts'
import { editSettings } from './settings-file.ts'
import { until } from './until.ts'

interface Server {
  url: string
  headers: { Authorization: string }
}

interface Content {
  type: string
  text?: string
  data?: string
}

interface Start {
  pid: number
  args: string[]
  reports: string
  policy: {
    excluded_apps: {
      password_managers: boolean
      exclude_bundle_ids: string[]
    }
  }
}

interface StandInWindow {
  window_id: number
  title: string
  is_on_screen: boolean
}

export interface Heard {
  status: number
  result: {
    instructions: string
    tools: { name: string }[]
    contents: { text: string }[]
    content: Content[]
    isError?: boolean
  }
  text: string
  pictures: number
  isError?: boolean
}

export const RECORDED = JSON.parse(readFileSync(
  join(
    import.meta.dirname,
    'fixtures/computer/recorded.json',
  ),
  'utf8',
)) as {
  initialize: { instructions: string }
  window: string
}

export function fakeDriver() {
  const folder = mkdtempSync(join(
    tmpdir(),
    'computer-',
  ))
  const program = join(
    folder,
    'driver.mjs',
  )
  cpSync(
    join(
      import.meta.dirname,
      'fixtures/computer',
    ),
    folder,
    { recursive: true },
  )
  chmodSync(
    program,
    0o755,
  )
  process.env.OTHRYS_COMPUTER_DRIVER = program
  process.env.COMPUTER_FIXTURE = folder
  const at = ({ name }: { name: string }) => join(
    folder,
    name,
  )
  const read = ({ name }: { name: string }) => existsSync(at({ name })) ? readFileSync(
    at({ name }),
    'utf8',
  ) : ''
  const lines = <Line>({ name }: { name: string }) => read({ name }).split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Line)

  return {
    read,
    breakDown: ({ broken }: { broken: boolean }) => chmodSync(
      program,
      broken ? 0o644 : 0o755,
    ),
    starts: () => lines<Start>({ name: 'starts.jsonl' }),
    launched: () => lines<string>({ name: 'launched.jsonl' }),
    windows: ({ windows }: { windows: Partial<StandInWindow>[] }) => writeFileSync(
      at({ name: 'windows' }),
      JSON.stringify(windows),
    ),
    hands: () => lines<Record<string, unknown>>({ name: 'hands.jsonl' }),
    steps: () => lines<{
      kind: string
      label?: string
      action: unknown
    }>({ name: 'steps.jsonl' }),
    write: ({
      name,
      text = '',
    }: {
      name: string
      text?: string
    }) => writeFileSync(
      at({ name }),
      text,
    ),
    unlock: () => rmSync(at({ name: 'locked' })),
    open: () => rmSync(at({ name: 'opening' })),
    clear: () => {
      for (const name of [
        'address',
        'alongside',
        'app',
        'arrives',
        'aside',
        'closes',
        'quits',
        'fades',
        'fading',
        'profiles',
        'swaps',
        'menu',
        'hides',
        'asked',
        'elements',
        'entered',
        'front',
        'garble',
        'hands.jsonl',
        'hold',
        'interrupted',
        'launched.jsonl',
        'locked',
        'opening',
        'opens',
        'permissions.json',
        'popup',
        'refuses',
        'returns',
        'scrambled',
        'shifts',
        'sister',
        'slow',
        'steps.jsonl',
        'suggests',
        'tabbed',
        'tree',
        'typed',
        'unguarded',
        'unsettled',
        'visited',
        'visits',
        'window',
        'window-32',
        'window-41',
        'window-50',
        'windows',
      ]) {
        rmSync(
          at({ name }),
          { force: true },
        )
      }
    },
  }
}

export const switchComputer = ({
  titanId,
  on,
}: {
  titanId: string
  on: boolean
}) => editSettings({
  change: ({ document }) => {
    document.titans[titanId]!.computer = on
  },
})

export const computerServer = ({ session }: { session: AgentSession }) =>
  (session.config?.mcpServers as Record<string, Server> | undefined)?.computer

export function askComputer({
  session,
  key,
}: {
  session: AgentSession
  key?: string
}) {
  const server = computerServer({ session })

  if (!server) {
    throw new Error('Othrys gave this agent no computer')
  }

  const variable = /\$\{(\w+)\}/.exec(server.headers.Authorization)![1]!

  const ask = async ({
    method,
    params,
    signal,
  }: {
    method: string
    params?: Record<string, unknown>
    signal?: AbortSignal
  }): Promise<Heard> => {
    const response = await fetch(
      server.url,
      {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${key ?? session.env[variable]}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: method.startsWith('notifications/') ? undefined : 1,
          method,
          params,
        }),
      },
    )
    const { result } = JSON.parse(await response.text() || '{}') as Pick<Heard, 'result'>

    return {
      status: response.status,
      result,
      text: result?.content?.map(({ text }) => text).join('\n') ?? '',
      pictures: result?.content?.filter(({ type }) => type === 'image').length ?? 0,
      isError: result?.isError,
    }
  }

  let view = 0

  const tool = async ({
    name,
    args = {},
    signal,
  }: {
    name: string
    args?: Record<string, unknown>
    signal?: AbortSignal
  }) => {
    const heard = await ask({
      method: 'tools/call',
      params: {
        name,
        arguments: args,
      },
      signal,
    })
    view = Number(/^Current view (\d+)/m.exec(heard.text)?.[1] ?? view)

    return heard
  }

  return {
    ask,
    tool,
    look: async ({
      titled = 'Casa Oliva',
      ...how
    }: Record<string, unknown> = {}) => {
      await tool({
        name: 'apps',
        args: { select: 1369 },
      })
      await tool({
        name: 'window',
        args: { titled },
      })

      return tool({
        name: 'computer',
        args: how,
      })
    },
    act: ({
      actions,
      signal,
    }: {
      actions: unknown[]
      signal?: AbortSignal
    }) => tool({
      name: 'computer',
      args: {
        view,
        actions,
      },
      signal,
    }),
  }
}

const AT_WORK = 'Use the computer for this task'
const LAUNCH = 'Brief for '

// KEEP: An agent asks from inside a turn, and the end of a turn lets go of its window. So its turn stays open until endTurns.
export function agentsAtWork({
  othrys,
  titan,
}: {
  othrys: Othrys
  titan: Titan
}) {
  switchComputer({
    titanId: titan.id,
    on: true,
  })
  const turns = othrys.claude.plan({
    titan: titan.id,
    match: ({ text }) => !text.includes(LAUNCH),
    hold: true,
    repeat: true,
  })

  return {
    start: async ({ key }: { key: string }) => {
      const { worker } = await titan.startTask({ key })
      await titan.owner({
        args: [
          'reply',
          key,
          '--text',
          AT_WORK,
        ],
      })
      await until({
        what: `the turn of ${key} to begin`,
        check: () => worker.received.some(text => text.includes(AT_WORK)),
      })

      return {
        worker,
        computer: askComputer({ session: worker }),
      }
    },
    endTurns: () => {
      turns.stop()
      turns.release()
    },
  }
}

// KEEP: Below the scratch folder by its own name, so that nothing here can reach the browser of whoever runs the tests.
const browserFolder = ({ browser }: { browser: string }) => join(
  process.env.OTHRYS_TEST_SCRATCH!,
  'home/Library/Application Support',
  browser,
)

export function writeBrowserState({
  browser,
  text,
}: {
  browser: string
  text: string
}): void {
  const folder = browserFolder({ browser })
  mkdirSync(
    folder,
    { recursive: true },
  )
  writeFileSync(
    join(
      folder,
      'Local State',
    ),
    text,
  )
}

export const writeBrowserProfiles = ({
  browser,
  profiles,
}: {
  browser: string
  profiles: Record<string, Record<string, string | boolean>>
}) => writeBrowserState({
  browser,
  text: JSON.stringify({ profile: { info_cache: profiles } }),
})

export const removeBrowser = ({ browser }: { browser: string }) => rmSync(
  browserFolder({ browser }),
  { recursive: true },
)
