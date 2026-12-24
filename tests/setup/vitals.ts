import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { readBody } from '#core/server-http.ts'

const recorded = ({ name }: { name: string }) => JSON.parse(readFileSync(
  join(
    import.meta.dirname,
    'fixtures/vitals',
    `${name}.json`,
  ),
  'utf8',
)) as Record<string, unknown>

const MINUTE_MS = 60_000
const HOT_AT = 13

// Every span asked for, filled with readings that rise and fall over 24 points, hot at the top of each rise.
function filled({ url }: { url: string }) {
  const asked = new URL(
    url,
    'http://vitals',
  ).searchParams
  const from = Date.parse(asked.get('from')!)
  const to = Date.parse(asked.get('to')!)
  const step = Math.max(
    MINUTE_MS,
    Math.ceil((to - from) / Number(asked.get('points')) / MINUTE_MS) * MINUTE_MS,
  )
  const starts = Array.from(
    { length: Math.ceil((to - from) / step) },
    (
      _,
      index,
    ) => from + index * step,
  )
  const at = ({ time }: { time: number }) => new Date(time).toISOString()

  return {
    from: at({ time: from }),
    to: at({ time: to }),
    points: starts.map((
      time,
      index,
    ) => {
      const load = Math.abs(index % 24 - 12) + 2

      return {
        at: at({ time }),
        minutes: step / MINUTE_MS,
        cores: {
          total: 15,
          inUse: load,
          most: load,
        },
        heat: {
          celsius: 40 + load,
          mostCelsius: 40 + load,
          hotMinutes: load > HOT_AT ? 1 : 0,
        },
        memory: {
          totalBytes: 51_539_607_552,
          usedBytes: load * 2 ** 30,
        },
      }
    }),
    hottest: {
      at: at({ time: from }),
      celsius: 54,
    },
    hot: {
      times: 1,
      minutes: 1,
      first: at({ time: from }),
    },
    since: '2020-01-01T00:00:00Z',
  }
}

export async function fakeVitals({ history = 'history' }: { history?: 'history' | 'history-before-pages' | 'filled' } = {}) {
  const asked: string[] = []
  let name = 'studio'
  let awake = true
  let held: Promise<void> | undefined

  const server = createServer(async (
    req,
    res,
  ) => {
    asked.push(`${req.method} ${req.url}`)

    if (!awake) {
      req.destroy()

      return
    }

    const answer = ({
      status = 200,
      body,
    }: {
      status?: number
      body: unknown
    }) => res.writeHead(
      status,
      { 'content-type': 'application/json; charset=utf-8' },
    ).end(JSON.stringify(body))

    if (req.method === 'PUT') {
      const { name: given } = await readBody({ req }) as { name: string | null }

      if (given && given.length > 60) {
        return answer({
          status: 400,
          body: { error: 'A name has at most 60 characters.' },
        })
      }

      name = given ?? 'studio'

      return answer({
        body: {
          name,
          computer: 'studio',
        },
      })
    }

    if (!req.url?.startsWith('/v1/history')) {
      return answer({
        body: {
          ...recorded({ name: 'now' }),
          name,
        },
      })
    }

    await held

    return answer({
      body: {
        ...history === 'filled' ? filled({ url: req.url }) : recorded({ name: history }),
        name,
      },
    })
  })
  await new Promise<void>(resolve => server.listen(
    0,
    '127.0.0.1',
    resolve,
  ))
  onTestFinished(() => {
    server.closeAllConnections()
    server.close()
  })

  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    sleep: () => {
      awake = false
    },
    wake: () => {
      awake = true
    },
    holdHistory: () => {
      const {
        promise,
        resolve,
      } = Promise.withResolvers<void>()
      held = promise

      return resolve
    },
  }
}
