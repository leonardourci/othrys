import { beforeAll, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { randomUUID } from 'node:crypto'
import { sendChatMessage } from '#web-titan/chat-send.ts'
import type { ServerMessage } from '#core/server-transport.ts'
import { titanIdentity, localToken } from '#core/server-state.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { createTitanConnection } from '#web-app/connection-store.ts'
import { startOthrys, until, type Othrys } from './setup/othrys.ts'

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

type PageSocket = {
  socket: WebSocket
  url: URL
  frames: ServerMessage[]
}

function connectPage({ primary }: { primary: string }) {
  const sockets: PageSocket[] = []
  let failHandshake = false

  class ClientSocket extends WebSocket {
    constructor({ href }: URL) {
      super(href)

      if (failHandshake) {
        this.terminate()
      }

      const frames: ServerMessage[] = []
      this.on(
        'message',
        text => frames.push(JSON.parse(String(text))),
      )
      sockets.push({
        socket: this,
        url: new URL(href),
        frames,
      })
    }
  }

  const events = new EventTarget()
  const metadata = new Map(Object.entries({
    'meta[name=othrys-installation]': titanIdentity({ titanId: '' }),
    'meta[name=othrys-titan]': primary,
    'meta[name=othrys-token]': localToken(),
  }).map(([
    selector,
    content,
  ]) => [
    selector,
    {
      content,
      setAttribute: () => {},
    },
  ]))
  const document = Object.assign(
    new EventTarget(),
    {
      visibilityState: 'visible',
      querySelector: metadata.get.bind(metadata),
    },
  )
  vi.stubGlobal(
    'document',
    document,
  )
  vi.stubGlobal(
    'window',
    events,
  )
  vi.stubGlobal(
    'addEventListener',
    events.addEventListener.bind(events),
  )
  vi.stubGlobal(
    'removeEventListener',
    events.removeEventListener.bind(events),
  )
  vi.stubGlobal(
    'dispatchEvent',
    events.dispatchEvent.bind(events),
  )
  vi.stubGlobal(
    'location',
    new URL(`http://127.0.0.1:${othrys.port()}/titan/${primary}/`),
  )
  vi.stubGlobal(
    'WebSocket',
    ClientSocket,
  )
  const storage = new Map<string, string>()
  vi.stubGlobal(
    'localStorage',
    {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (
        key: string,
        value: string,
      ) => storage.set(
        key,
        value,
      ),
      removeItem: (key: string) => storage.delete(key),
    },
  )
  const client = createTitanConnection()
  const stop = client.start()

  return {
    client,
    sockets,
    failNewConnections: () => {
      failHandshake = true
    },
    close: () => {
      stop()

      for (const { socket } of sockets) {
        socket.terminate()
      }

      vi.unstubAllGlobals()
    },
  }
}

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
    } = connectPage({ primary: primary.id })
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
    } = connectPage({ primary: primary.id })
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
    } = connectPage({ primary: primary.id })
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
    } = connectPage({ primary: primary.id })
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
  'a frame the page cannot read and a retried subscription reach only the logs while the page resyncs',
  async () => {
    const primary = await othrys.titan()
    const {
      client,
      sockets,
      close,
    } = connectPage({ primary: primary.id })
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

      pageLog.mockClear()
      deliverSocketFrame({ data: '{"type":' })
      await until({
        what: 'the unreadable frame to be logged and the page to resync',
        check: () => !!client.snapshot().connected,
      })
      expect(pageLog).toHaveBeenCalledWith(expect.objectContaining({
        operation: 'page.update',
        level: 'error',
      }))

      const subscribed = frames.findLast(frame => frame.scope === primary.id && frame.subscription)

      if (!subscribed?.subscription) {
        throw new Error('The Titan did not subscribe')
      }

      pageLog.mockClear()
      deliverSocketFrame({
        data: JSON.stringify({
          type: 'scope-error',
          scope: primary.id,
          subscription: subscribed.subscription,
          error: 'Titan is starting',
          code: 'NOT_RUNNING',
        }),
      })
      await until({
        what: 'the Titan subscription to recover',
        check: () => !!client.snapshot().connected,
      })
      expect(pageLog).toHaveBeenCalledWith(expect.objectContaining({
        operation: 'page.recovery',
        level: 'warn',
        status: 'retry',
        name: 'NOT_RUNNING',
      }))
      expect(recoveries.filter(recovery => recovery !== null)).toEqual([])
    } finally {
      unsubscribe()
      close()
    }
  },
)

const sendLines = ({ messageId }: { messageId: string }) => pageLog.mock.calls
  .map(([line]) => line)
  .filter(line => line.messageId === messageId)

test(
  'the page logs how long each send stayed grey and waited for its turn',
  async () => {
    const primary = await othrys.titan()
    const {
      client,
      close,
    } = connectPage({ primary: primary.id })
    const command = client.commandFor({ id: primary.id })

    try {
      await until({
        what: 'the Titan to connect',
        check: () => !!client.snapshot().connected,
      })
      const local = randomUUID()
      await sendChatMessage({
        command,
        card: TITAN_CARD,
        text: 'private owner words',
        id: local,
      })
      await until({
        what: 'both timings of the send',
        check: () => sendLines({ messageId: local }).length === 2,
      })
      const logged = sendLines({ messageId: local })

      expect(logged.map(line => line.operation).toSorted()).toEqual([
        'page.send-ack',
        'page.send-turn',
      ])

      for (const line of logged) {
        expect(line).toMatchObject({
          titanId: primary.id,
          ms: expect.any(Number),
          connection: 'local',
          visibility: 'visible',
        })
      }

      expect(JSON.stringify(logged)).not.toContain('private owner words')

      vi.stubGlobal(
        'location',
        new URL(`https://owner.example.ts.net/titan/${primary.id}/`),
      )
      Object.assign(
        document,
        { visibilityState: 'hidden' },
      )
      const remote = randomUUID()
      await sendChatMessage({
        command,
        card: TITAN_CARD,
        text: 'sent from far away',
        id: remote,
      })

      expect(sendLines({ messageId: remote })).toContainEqual(expect.objectContaining({
        operation: 'page.send-ack',
        connection: 'remote',
        visibility: 'hidden',
      }))
    } finally {
      close()
    }
  },
)

test(
  'a task send stays grey until the task chat shows it',
  async () => {
    const primary = await othrys.titan()
    await primary.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--key',
        'timed',
        '--title',
        'Timed send',
      ],
    })
    const task = await primary.task({ key: 'timed' })
    const {
      client,
      close,
    } = connectPage({ primary: primary.id })
    const command = client.commandFor({ id: primary.id })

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
      const id = randomUUID()
      await sendChatMessage({
        command,
        card: task.id,
        text: 'start on this',
        id,
      })
      await until({
        what: 'the grey time once the chat has the message',
        check: () => sendLines({ messageId: id }).some(line => line.operation === 'page.send-ack'),
      })

      expect(sendLines({ messageId: id })).toContainEqual(expect.objectContaining({
        operation: 'page.send-ack',
        taskId: task.id,
      }))
    } finally {
      close()
    }
  },
)
