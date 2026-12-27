// Runs for: apps/web/src/app, apps/web/src/connection, apps/web/src/poleis/polis-bar.tsx, apps/web/src/poleis/polis-last-titan.ts, apps/web/src/poleis/polis-looks.tsx, apps/web/src/shared, apps/web/src/tasks, apps/web/src/titan
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { TITAN_CARD } from '#titan/identity.ts'
import { localToken } from '#app/server-state.ts'
import { openPage, startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { connectPage } from '../setup/connection-page.ts'
import { emptyTitan } from '#store/empty-titan.ts'
import type { TitanSummary } from '#connection/server-titans.ts'
import { createConnectionRequests } from '#web-connection/connection-requests.ts'
import type { Request, Scope } from '#web-connection/connection-model.ts'
import { pendingTitan } from '#web-connection/pending-state.ts'
import { createSendTimings } from '#web-app/send-timings.ts'
import { createPendingResource } from '#web-shared/pending-intents.ts'
import { createPendingTurns } from '#web-agents/pending-turns.ts'

const pageLog = vi.hoisted(() => vi.fn())

vi.mock(
  '#web-app/log.ts',
  () => ({
    log: pageLog,
    setLogMode: () => {},
    startPageLog: () => () => {},
    takeFrames: () => ({}),
  }),
)

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'a client resumes an unchanged home with only ready and retains every Titan state',
  async () => {
    const primary = await othrys.titan()
    const background = await othrys.titan()
    await background.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'saved',
        '--title',
        'Saved before disconnect',
      ],
    })
    const task = await background.task({ key: 'saved' })
    const {
      client,
      sockets,
      close,
    } = connectPage({
      port: othrys.port(),
      primary: primary.id,
    })
    const connected = () => [
      primary.id,
      background.id,
    ].every(id => client.shownWorkspaces()
      .some(workspace => workspace.navigation.titanId === id && workspace.connected))
    const taskCards = () => client.shownWorkspaces().map(workspace => ({
      titan: workspace.navigation.titanId,
      cards: Object.values(workspace.state.cards).filter(card => card.id !== TITAN_CARD)
        .map(card => ({
          id: card.id,
          title: card.title,
          project: card.project,
        })),
    }))

    try {
      await until({
        what: 'both Titan subscriptions to become current',
        check: connected,
      })
      const initial = sockets[0]!
      const ready = initial.frames.findLast(frame => frame.type === 'home.ready')!

      if (ready.type !== 'home.ready') {
        throw new Error('The initial home did not become ready')
      }

      const saved = client.shownWorkspaces().find(
        workspace => workspace.navigation.titanId === background.id,
      )!
      const state = saved.state
      const cards = taskCards()
      expect(state.cards[task.id]?.title).toBe('Saved before disconnect')
      initial.socket.close()
      await until({
        what: 'the same home cursor to reconnect',
        check: () => sockets.length === 2 && sockets[1]!.frames.some(frame => frame.type === 'home.ready')
          && connected(),
      })
      const resumed = sockets[1]!
      expect(JSON.parse(resumed.url.searchParams.get('cursor')!)).toEqual(ready.cursor)
      expect(resumed.frames.filter(frame => frame.type.startsWith('home.'))).toEqual([ready])
      const current = client.shownWorkspaces().find(
        workspace => workspace.navigation.titanId === background.id,
      )!
      expect(current.state.seq).toBe(state.seq)
      expect(taskCards()).toEqual(cards)
      expect(current.state.cards[task.id]?.title).toBe('Saved before disconnect')
    } finally {
      close()
    }
  },
)

test(
  'a read that changes nothing keeps the page snapshot, and another Titan\'s change still reaches the page',
  async () => {
    const primary = await othrys.titan()
    const background = await othrys.titan()
    const {
      client,
      close,
    } = connectPage({
      port: othrys.port(),
      primary: primary.id,
    })
    const shown = ({ id }: { id: string }) => client.shownWorkspaces()
      .find(workspace => workspace.navigation.titanId === id)
    const onChange = vi.fn()
    const unsubscribe = client.subscribe(onChange)

    try {
      await until({
        what: 'both Titans to connect and the visible task spend to arrive',
        check: () => [
          primary.id,
          background.id,
        ].every(id => !!shown({ id })?.connected)
          && client.shownWorkspaces().every(workspace => Object.values(workspace.state.cards)
            .every(card => card.id === TITAN_CARD || ('spend' in card && card.spend !== undefined))),
      })
      const snapshot = client.snapshot()
      const workspaces = client.shownWorkspaces()
      onChange.mockClear()
      await client.commandFor({ id: primary.id })({
        name: 'rule',
        args: ['list'],
      })
      expect(client.snapshot()).toBe(snapshot)
      expect(client.shownWorkspaces()).toBe(workspaces)
      expect(onChange).not.toHaveBeenCalled()

      await background.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          'elsewhere',
          '--title',
          'Made in the other Titan',
        ],
      })
      const task = await background.task({ key: 'elsewhere' })
      await until({
        what: 'the other Titan\'s new task to reach the page',
        check: () => shown({ id: background.id })?.state.cards[task.id]?.title === 'Made in the other Titan',
      })
      expect(onChange).toHaveBeenCalled()
      vi.stubGlobal(
        'history',
        { pushState: vi.fn() },
      )
      await client.navigate({ url: `/titan/${background.id}/` })
      expect(client.snapshot().navigation.titanId).toBe(background.id)
      expect(client.snapshot()).toBe(shown({ id: background.id }))
    } finally {
      unsubscribe()
      close()
    }
  },
)

test(
  'opening a page with many cards takes a handful of messages and brings every card\'s activity',
  async () => {
    const titan = await othrys.titan()
    const keys = Array.from(
      { length: 40 },
      (
        _,
        index,
      ) => `card-${index}`,
    )

    for (const key of keys) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--no-start',
          '--key',
          key,
          '--title',
          key,
        ],
      })
    }

    const tasks = await Promise.all(keys.map(key => titan.task({ key })))

    const openUntilComplete = async () => {
      const waiting = new Set(tasks.map(task => task.id))
      let messages = 0
      const page = await openPage({
        port: othrys.port(),
        titanId: titan.id,
        receive({ message }) {
          if (message.type !== 'latest' || !waiting.size) {
            return
          }

          messages += 1

          for (const id of Object.keys(message.spend ?? {})) {
            waiting.delete(id)
          }
        },
      })

      try {
        await until({
          what: 'the activity of every card',
          check: () => !waiting.size,
        })
      } finally {
        page.close()
      }

      return messages
    }

    // The first page waits for the server to count spend, so the second gets it all on connecting.
    await openUntilComplete()
    expect(await openUntilComplete()).toBeLessThan(5)
  },
)

test(
  'a worker chat reopens from cache and older closed pages are evicted',
  async () => {
    const primary = await othrys.titan()
    await primary.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'reopened',
        '--title',
        'Opened twice',
      ],
    })
    const task = await primary.task({ key: 'reopened' })
    const {
      client,
      close,
    } = connectPage({
      port: othrys.port(),
      primary: primary.id,
    })
    const command = client.commandFor({ id: primary.id })
    const pages = () => client.shownWorkspaces()
      .find(workspace => workspace.navigation.titanId === primary.id)?.taskThreads
    const thread = () => pages()?.[task.id]

    try {
      await until({
        what: 'the Titan to connect',
        check: () => !!client.snapshot().connected,
      })
      await command({
        name: 'page',
        args: [
          '--card',
          task.id,
        ],
      })
      await command({
        name: 'thread',
        args: [task.id],
      })
      await until({
        what: 'the worker chat page to load',
        check: () => thread()?.card === task.id,
      })
      const loaded = thread()
      await command({
        name: 'page',
        args: [],
      })
      await command({
        name: 'page',
        args: [
          '--card',
          task.id,
        ],
      })
      expect(thread()).toBe(loaded)

      const otherCards: string[] = []

      for (let index = 0; index < 9; index++) {
        const key = `other-${index}`
        await primary.owner({
          args: [
            'task',
            'create',
            '--no-start',
            '--key',
            key,
            '--title',
            key,
          ],
        })
        const other = await primary.task({ key })
        otherCards.push(other.id)
        await until({
          what: `${key} to reach the page`,
          check: () => !!client.shownWorkspaces()
            .find(workspace => workspace.navigation.titanId === primary.id)?.state.cards[other.id],
        })
        await command({
          name: 'thread',
          args: [other.id],
        })
      }

      const expectedCards = [
        task.id,
        ...otherCards.slice(1),
      ].sort()
      expect(Object.keys(pages() ?? {}).sort()).toEqual(expectedCards)
    } finally {
      close()
    }
  },
)

test(
  'a dropped socket the first reconnect repairs stays off the page, and a reconnect that fails shows offline',
  async () => {
    const primary = await othrys.titan()
    const {
      client,
      sockets,
      failNewConnections,
      close,
    } = connectPage({
      port: othrys.port(),
      primary: primary.id,
    })
    const offline: boolean[] = []
    const unsubscribe = client.subscribe(() => offline.push(client.snapshot().offline))

    try {
      await until({
        what: 'the Titan to connect',
        check: () => !!client.snapshot().connected,
      })
      sockets[0]!.socket.close()
      await until({
        what: 'the page to reconnect',
        check: () => sockets.length === 2 && !!client.snapshot().connected,
      })
      expect(offline).not.toContain(true)

      failNewConnections()
      sockets[1]!.socket.close()
      await until({
        what: 'the failed reconnect to show offline',
        check: () => client.snapshot().offline,
      })
    } finally {
      unsubscribe()
      close()
    }
  },
)

test(
  'a message sent while the server is closing reaches Titan through the next one, without an error',
  async () => {
    const primary = await othrys.titan()
    const {
      client,
      sockets,
      close,
    } = connectPage({
      port: othrys.port(),
      primary: primary.id,
    })
    const bin = primary.folder({ name: 'slow-claude' })
    const answering = join(
      bin,
      'answering',
    )
    const finish = join(
      bin,
      'finish',
    )
    writeFileSync(
      join(
        bin,
        'claude',
      ),
      `#!/bin/sh\n: > '${answering}'\nwhile [ ! -e '${finish}' ]; do sleep 0.05; done\n`,
      { mode: 0o755 },
    )
    vi.stubEnv(
      'PATH',
      `${bin}:${process.env.PATH}`,
    )
    const command = client.commandFor({ id: primary.id })
    const errors: string[] = []
    const unsubscribe = client.subscribe(() => errors.push(client.snapshot().error))

    try {
      await until({
        what: 'the Titan to connect',
        check: () => !!client.snapshot().connected,
      })
      command({
        name: 'setup',
        args: ['check'],
      })
        .catch(() => {})
      await until({
        what: 'a command that keeps the server closing',
        check: () => existsSync(answering),
      })
      const restarted = othrys.restart()
      const text = 'Sent while Othrys was closing'
      const sent = command({
        name: 'titan',
        args: [
          'send',
          `--text=${text}`,
          '--event-id',
          'sent-while-closing',
        ],
      })
      expect(sockets).toHaveLength(1)
      writeFileSync(
        finish,
        '',
      )
      await restarted
      await sent
      const arrived = () => othrys.claude.sessions
        .filter(session => session.env.OTHRYS_TITAN === primary.id)
        .flatMap(session => session.received)
        .filter(received => received.includes(text)).length
      await until({
        what: 'the message to reach Titan',
        check: () => arrived() > 0,
      })
      expect(arrived()).toBe(1)
      expect(errors.filter(Boolean)).toEqual([])
    } finally {
      vi.unstubAllEnvs()
      unsubscribe()
      close()
    }
  },
)

test(
  'a frame the page cannot read and a refused subscription make the page ask again, without a notice',
  async () => {
    const primary = await othrys.titan()
    const {
      client,
      sockets,
      close,
    } = connectPage({
      port: othrys.port(),
      primary: primary.id,
    })
    const recoveries: unknown[] = []
    const unsubscribe = client.subscribe(() => recoveries.push(client.snapshot().recovery))

    try {
      await until({
        what: 'the Titan to connect',
        check: () => !!client.snapshot().connected,
      })
      const {
        socket,
        frames,
      } = sockets[0]!

      const deliverSocketFrame = ({ data }: { data: string }) => {
        const receive = socket.onmessage

        if (!receive) {
          throw new Error('The page has no WebSocket message handler')
        }

        receive.call(
          socket,
          { data } as WebSocket.MessageEvent,
        )
      }

      const answered = async ({ data }: { data: string }) => {
        const before = frames.length
        deliverSocketFrame({ data })
        await until({
          what: 'the server to answer the page again',
          check: () => frames.slice(before).some(frame => frame.type === 'latest' && frame.scope === primary.id)
            && !!client.snapshot().connected,
        })
      }

      await answered({ data: '{"type":' })

      const subscribed = frames.findLast(frame => frame.scope === primary.id && frame.subscription)

      if (!subscribed?.subscription) {
        throw new Error('The Titan did not subscribe')
      }

      await answered({
        data: JSON.stringify({
          type: 'scope-error',
          scope: primary.id,
          subscription: subscribed.subscription,
          error: 'Titan is starting',
          code: 'NOT_RUNNING',
        }),
      })
      expect(recoveries.filter(recovery => recovery !== null)).toEqual([])
    } finally {
      unsubscribe()
      close()
    }
  },
)

function commandQueue() {
  vi.stubGlobal(
    'document',
    { querySelector: () => ({ content: 'token' }) },
  )
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const sent: {
    id: string
    name: string
  }[] = []
  const scope = {
    id: 'queue',
    identity: 'queue',
    ready: true,
    error: '',
    resource: pendingTitan({
      scope: `queue:${randomUUID()}`,
      confirmed: {
        ...emptyTitan(),
        seq: 1,
      },
    }),
    turns: createPendingTurns({ scope: `queue-turns:${randomUUID()}` }),
  } as unknown as Scope
  const queue = createConnectionRequests({
    connection: { socket: { readyState: 1 } as never },
    requests: new Map<string, Request>(),
    titans: createPendingResource<TitanSummary[], TitanSummary>({
      scope: `queue-titans:${randomUUID()}`,
      confirmed: [],
      adapter: {
        project: ({ state }) => state,
        represented: () => true,
      },
    }),
    publish: () => {},
    subscribe: () => {},
    persistSaves: () => {},
    updateTitans: () => {},
    send: ({ message }) => {
      sent.push(message as {
        id: string
        name: string
      })
    },
    sendTimings: createSendTimings(),
  })
  const viewEdit = ({ collapsed }: { collapsed: boolean }) => queue.command({
    scope,
    name: 'view',
    args: [
      'set',
      '--json',
      JSON.stringify({ workspace: { collapsed } }),
      '--event-id',
      randomUUID(),
    ],
  })

  const answer = ({
    index,
    stateSeq,
  }: {
    index: number
    stateSeq?: number
  }) => {
    const { id } = sent[index]!
    queue.respond({
      scope,
      id,
      message: {
        type: 'receipt',
        id,
        ...stateSeq === undefined ? {} : { stateSeq },
      },
    })
  }

  return {
    scope,
    sent,
    queue,
    viewEdit,
    answer,
  }
}

test(
  'an edit the state never shows holds back only later edits of its own target, and one whose receipt carries no sequence holds nothing back',
  async () => {
    const {
      scope,
      sent,
      queue,
      viewEdit,
      answer,
    } = commandQueue()
    const stuck = viewEdit({ collapsed: true })
    queue.flush()
    answer({
      index: 0,
      stateSeq: 5,
    })
    await stuck
    expect(scope.resource.snapshot().intents.map(intent => intent.stage)).toEqual(['accepted'])

    const create = queue.command({
      scope,
      name: 'task',
      args: [
        'create',
        '--title',
        'Saved after a stuck edit',
        '--no-start',
        '--event-id',
        randomUUID(),
      ],
    })
    const sameTarget = viewEdit({ collapsed: false })
    queue.flush()
    expect(sent.map(message => message.name)).toEqual([
      'view',
      'task',
    ])

    scope.resource.confirm({
      state: {
        ...emptyTitan(),
        seq: 5,
      },
    })
    queue.flush()
    expect(sent.map(message => message.name)).toEqual([
      'view',
      'task',
      'view',
    ])
    answer({ index: 1 })
    answer({ index: 2 })
    await Promise.all([
      create,
      sameTarget,
    ])

    const unnumbered = viewEdit({ collapsed: true })
    queue.flush()
    answer({ index: 3 })
    await unnumbered
    expect(scope.resource.snapshot().intents.find(intent => intent.id === sent[3]!.id)?.stage).toBe('confirmed')
    const next = viewEdit({ collapsed: false })
    queue.flush()
    expect(sent).toHaveLength(5)
    answer({ index: 4 })
    await next
  },
)

test(
  'the page socket deflates the home snapshot it sends',
  async () => {
    const titan = await othrys.titan()
    const socket = new WebSocket(`ws://127.0.0.1:${othrys.port()}/ws?home=1&token=${localToken()}`)
    onTestFinished(() => socket.close())
    const snapshot = await new Promise<string>((
      resolve,
      reject,
    ) => {
      socket.on(
        'message',
        (data: unknown) => {
          const text = String(data)

          if ((JSON.parse(text) as { type: string }).type === 'home.snapshot') {
            resolve(text)
          }
        },
      )
      socket.on(
        'error',
        reject,
      )
    })
    expect(socket.extensions).toContain('permessage-deflate')
    expect(snapshot).toContain(titan.id)
  },
)
