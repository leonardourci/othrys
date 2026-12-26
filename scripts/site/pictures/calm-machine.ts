// A made-up computer for the Machines picture: it answers as `othrys-vitals` does, with an afternoon of work in smooth curves.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'

const GIGABYTE = 2 ** 30
const MINUTE_MS = 60_000
const CORES = 12
const MEMORY_GB = 32
const NOW = {
  cores: 4.6,
  celsius: 58,
  memory: 17.5,
}

const recordedNow = JSON.parse(readFileSync(
  join(
    import.meta.dirname,
    '../../../apps/vitals/tests/recorded/answers/now.json',
  ),
  'utf8',
)) as Record<string, object>

// Two busy stretches between calm ones, ending where the machine is now.
const loadAt = ({ share }: { share: number }) => 0.16
  + 0.5 * Math.exp(-(((share - 0.32) / 0.09) ** 2))
  + 0.34 * Math.exp(-(((share - 0.68) / 0.12) ** 2))
  + 0.22 * share ** 6
  + 0.025 * Math.sin(share * 61) + 0.018 * Math.sin(share * 143)

function history({ url }: { url: string }) {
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
  const at = ({ time }: { time: number }) => new Date(time).toISOString()
  const points = Array.from(
    { length: Math.ceil((to - from) / step) },
    (
      _,
      index,
    ) => {
      const load = loadAt({ share: index * step / (to - from) })

      return {
        at: at({ time: from + index * step }),
        minutes: step / MINUTE_MS,
        cores: {
          total: CORES,
          inUse: load * CORES,
          most: load * CORES,
        },
        heat: {
          celsius: 44 + load * 38,
          mostCelsius: 45 + load * 38,
          hotMinutes: 0,
        },
        memory: {
          totalBytes: MEMORY_GB * GIGABYTE,
          usedBytes: (11 + load * 17) * GIGABYTE,
        },
      }
    },
  )
  const hottest = points.toSorted((
    left,
    right,
  ) => right.heat.celsius - left.heat.celsius)[0]!

  return {
    name: 'studio',
    from: at({ time: from }),
    to: at({ time: to }),
    points,
    hottest: {
      at: hottest.at,
      celsius: Math.round(hottest.heat.celsius),
    },
    hot: {
      times: 0,
      minutes: 0,
      first: null,
    },
    since: at({ time: from }),
  }
}

const now = () => ({
  ...recordedNow,
  at: new Date().toISOString(),
  system: 'macOS 26',
  cores: {
    ...recordedNow.cores,
    total: CORES,
    inUse: NOW.cores,
  },
  heat: {
    ...recordedNow.heat,
    celsius: NOW.celsius,
    state: 'normal',
  },
  memory: {
    totalBytes: MEMORY_GB * GIGABYTE,
    usedBytes: NOW.memory * GIGABYTE,
  },
  disk: {
    totalBytes: 1000 * 10 ** 9,
    usedBytes: 412 * 10 ** 9,
    nearlyFullSince: null,
  },
})

export async function calmMachine(): Promise<string> {
  const server = createServer((
    request,
    response,
  ) => {
    const url = request.url ?? ''
    const answer = url.startsWith('/v1/history') ? history({ url }) : now()
    const known = !url.startsWith('/v1/runs')
    response.writeHead(
      known ? 200 : 404,
      { 'content-type': 'application/json; charset=utf-8' },
    )
    response.end(JSON.stringify(known ? answer : { error: 'There is no such address.' }))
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

  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
