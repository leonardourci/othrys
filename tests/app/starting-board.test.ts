// Runs for: apps/server/app, apps/server/connection, apps/server/store, apps/web/src/app, apps/web/src/connection, apps/web/src/poleis/polis-bar.tsx, apps/web/src/poleis/polis-last-titan.ts, apps/web/src/poleis/polis-looks.tsx, apps/web/src/titan
import { connect } from 'node:net'
import { once } from 'node:events'
import { listenWhileStarting } from '#connection/startup/http.ts'
import * as savedPages from '#connection/startup/saved-page.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { closeNativeHomes, nativeHome } from '#store/native-home.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { localToken } from '#app/server-state.ts'
import { startOthrys, until } from '../setup/othrys.ts'
import { workerLine } from '../setup/worker-log.ts'
import { loadTitan } from '#store/store.ts'
import { pendingWakeItems } from '#titan/wake-items.ts'
import { createProject } from '../setup/projects.ts'

const gate = vi.hoisted(() => ({
  armed: false,
  entered: () => {},
  wait: Promise.resolve(),
}))

vi.mock(
  'node:timers/promises',
  async () => {
    const timers = await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises')

    return {
      ...timers,
      // eslint-disable-next-line othrys/object-params -- Node owns the timer signature.
      setImmediate: async (...args: Parameters<typeof timers.setImmediate>) => {
        if (gate.armed) {
          gate.armed = false
          gate.entered()
          await gate.wait
        }

        return timers.setImmediate(...args)
      },
    }
  },
)

// The loader steps aside only after some milliseconds of work, and a test's home loads faster than that.
const STEP_ASIDE_MS = 10
const now = performance.now.bind(performance)
let ahead = 0

beforeAll(() => {
  vi.spyOn(
    performance,
    'now',
  ).mockImplementation(() => {
    if (gate.armed) {
      ahead += STEP_ASIDE_MS
    }

    return now() + ahead
  })
})

let app: Awaited<ReturnType<typeof startOthrys>>
beforeAll(async () => {
  app = await startOthrys()
})

test(
  'HTTP serves the saved board read-only while native recovery is still starting',
  async () => {
    const titan = await app.titan()
    const project = 'saved-board'
    await createProject({
      titan,
      landing: 'branch',
      name: project,
    })
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Visible during startup',
        '--project',
        project,
      ],
    })
    const id = created.card.id as string
    await titan.owner({
      args: [
        'titan',
        'send',
        '--text',
        'Saved startup conversation',
      ],
    })
    const port = app.port()
    await app.stop()

    let release = () => {}
    gate.wait = new Promise<void>(resolve => {
      release = resolve
    })
    const paused = new Promise<string>(resolve => {
      gate.entered = () => resolve('starting')
    })
    gate.armed = true
    const starting = app.start()

    try {
      const phase = await Promise.race([
        paused,
        starting.then(() => 'ready'),
      ])
      expect(phase).toBe('starting')
      const origin = `http://127.0.0.1:${port}`
      const health = await fetch(`${origin}/health`)
      expect(health.status).toBe(200)
      expect(await health.json()).toMatchObject({ ready: false })
      const html = await fetch(`${origin}/titan/${titan.id}/`)
      expect(html.status).toBe(200)
      expect(await html.text()).toContain('othrys-token')
      expect((await fetch(
        `${origin}/health`,
        { headers: { origin: 'https://untrusted.invalid' } },
      )).status).toBe(403)
      const url = `${origin}/api/startup?scope=${titan.id}`
      expect((await fetch(url)).status).toBe(401)
      const headers = { authorization: `Bearer ${localToken()}` }
      const saved = await fetch(
        url,
        {
          headers: {
            ...headers,
            'accept-encoding': 'br',
          },
        },
      )
      expect(saved.status).toBe(200)
      expect(saved.headers.get('content-encoding')).toBe('br')
      const page = await saved.json()
      expect(page.starting).toBe(true)
      expect(JSON.stringify(page.threads[titan.id].find((thread: { card: string }) => thread.card === TITAN_CARD))).toContain('Saved startup conversation')
      expect(page.home.scopes[titan.id].state.cards[id].title).toBe('Visible during startup')
      const columns = page.home.scopes[titan.id].state.projects as { name: string }[]
      expect(columns.map(column => column.name)).toContain(project)

      for (const encoding of [
        'identity',
        'br;q=0',
      ]) {
        const plain = await fetch(
          url,
          {
            headers: {
              ...headers,
              'accept-encoding': encoding,
            },
          },
        )
        expect(plain.status).toBe(200)
        expect(plain.headers.get('content-encoding')).toBeNull()
        expect(plain.headers.get('vary')).toBe('accept-encoding')
        expect(await plain.json()).toEqual(page)
      }

      const write = await fetch(
        `${origin}/api/cli`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: 'task',
            args: [
              'rename',
              id,
              '--title',
              'Must not land',
            ],
          }),
        },
      )
      expect(write.status).toBe(503)
      expect(await write.json()).toMatchObject({ code: 'STARTING' })
    } finally {
      gate.armed = false
      release()
      await starting
    }

    expect(nativeHome().read({ titan: titan.id }).state.cards[id]?.title).toBe('Visible during startup')
    const live = await fetch(
      `http://127.0.0.1:${app.port()}/api/startup?scope=${titan.id}`,
      {
        headers: { authorization: `Bearer ${localToken()}` },
      },
    )
    expect(await live.json()).toMatchObject({ starting: false })
  },
)

test(
  'the saved board lists the updates waiting for Titan, as the live board does',
  async () => {
    const titan = await app.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Report while Titan is hidden',
        '--key',
        'hidden-report',
      ],
    })
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ hiddenTitans: [titan.id] }),
      ],
    })
    const task = await workerLine({
      titan,
      key: 'hidden-report',
      line: 'done: Ready for review',
    })
    await until({
      what: 'the report to wait for Titan',
      check: () => pendingWakeItems({ state: loadTitan({ titanId: titan.id }).state })
        .some(note => note.task === task.id),
    })
    const port = app.port()
    await app.stop()
    let release = () => {}
    gate.wait = new Promise<void>(resolve => {
      release = resolve
    })
    const paused = new Promise<string>(resolve => {
      gate.entered = () => resolve('starting')
    })
    gate.armed = true
    const starting = app.start()

    try {
      expect(await Promise.race([
        paused,
        starting.then(() => 'ready'),
      ])).toBe('starting')
      const saved = await fetch(
        `http://127.0.0.1:${port}/api/startup?scope=${titan.id}`,
        { headers: { authorization: `Bearer ${localToken()}` } },
      )
      const page = await saved.json()
      const waiting = page.home.scopes[titan.id].queue.waiting as { card: string }[]
      expect(waiting.map(item => item.card)).toContain(task.id)
    } finally {
      gate.armed = false
      release()
      await starting
    }
  },
)

test(
  'the saved chat already holds what the live chat that replaces it shows, with the tasks Titan acted on',
  async () => {
    const titan = await app.titan()
    await titan.chat({ text: 'Split the work' })
    const created = await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Split off by Titan',
        '--actor',
        'titan',
      ],
    })
    await titan.chat({ text: 'Thank you' })
    const port = app.port()
    await app.stop()
    await closeNativeHomes()
    let release = () => {}
    gate.wait = new Promise<void>(resolve => {
      release = resolve
    })
    const paused = new Promise<string>(resolve => {
      gate.entered = () => resolve('starting')
    })
    gate.armed = true
    const starting = app.start()
    const shown = ({ thread }: { thread: ThreadPage }) => ({
      entries: thread.conversation?.entries.map(({
        id,
        text,
      }) => ({
        id,
        text,
      })),
      folds: thread.conversation?.folds,
      trailing: thread.conversation?.trailing,
      actions: thread.actions?.map(event => event.cardId),
    })
    let saved: ThreadPage

    try {
      expect(await Promise.race([
        paused,
        starting.then(() => 'ready'),
      ])).toBe('starting')
      const answer = await fetch(
        `http://127.0.0.1:${port}/api/startup?scope=${titan.id}`,
        { headers: { authorization: `Bearer ${localToken()}` } },
      )
      const page = await answer.json() as { threads: Record<string, ThreadPage[]> }
      saved = page.threads[titan.id]!.find(thread => thread.card === TITAN_CARD)!
    } finally {
      gate.armed = false
      release()
      await starting
    }

    const page = await titan.page()
    onTestFinished(() => page.close())
    const { thread } = await page.send({
      name: 'thread',
      args: [TITAN_CARD],
    }) as unknown as { thread: ThreadPage }
    expect(shown({ thread: saved })).toEqual(shown({ thread }))
    expect(shown({ thread: saved }).actions).toContain(created.card.id)
  },
)

test(
  'a failed saved board read can recover on the next startup request',
  async () => {
    const early = await listenWhileStarting({
      port: 0,
      titanId: 'default',
      pageServed: () => {},
    })
    const readSavedHome = vi.spyOn(
      savedPages,
      'readSavedHome',
    )
      .mockRejectedValueOnce(new Error('saved board temporarily unavailable'))

    try {
      const port = (early.http.address() as { port: number }).port
      const url = `http://127.0.0.1:${port}/api/startup`
      const headers = { authorization: `Bearer ${localToken()}` }
      const failed = await fetch(
        url,
        { headers },
      )
      expect(failed.status).toBe(500)
      expect(await failed.json()).toMatchObject({ code: 'STARTING' })
      const recovered = await fetch(
        url,
        { headers },
      )
      expect(recovered.status).toBe(200)
      expect(await recovered.json()).toMatchObject({ starting: true })
    } finally {
      readSavedHome.mockRestore()
      await early.close()
    }
  },
)

test.each([
  {
    kind: 'incomplete request',
    request: 'GET /health HTTP/1.1\r\n',
  },
  {
    kind: 'upgrade',
    request: 'GET /ws HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
  },
])(
  'the starting listener closes incomplete and upgraded requests so a failed startup can release its port: $kind',
  async ({ request }) => {
    const early = await listenWhileStarting({
      port: 0,
      titanId: 'default',
      pageServed: () => {},
    })
    const port = (early.http.address() as { port: number }).port
    const connection = once(
      early.http,
      'connection',
    )
    const client = connect({
      port,
      host: '127.0.0.1',
      allowHalfOpen: true,
    })
    client.on(
      'error',
      () => {},
    )
    const [accepted] = await connection
    const received = once(
      accepted,
      'data',
    )
    client.write(request)
    await received

    try {
      await early.close()
      const restarted = await listenWhileStarting({
        port,
        titanId: 'default',
        pageServed: () => {},
      })
      await restarted.close()
    } finally {
      client.destroy()
      accepted.destroy()

      if (early.http.listening) {
        await early.close()
      }
    }
  },
)
