import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { readBody } from '#connection/server-http.ts'
import type { MachineReading } from '#machines/model.ts'

const recorded = ({ name }: { name: 'now' | 'now-disk-nearly-full' | 'points' | 'minutes' }) => JSON.parse(readFileSync(
  join(
    import.meta.dirname,
    '../../apps/vitals/tests/recorded/answers',
    `${name}.json`,
  ),
  'utf8',
)) as Record<string, unknown>

const NO_HEAT = {
  celsius: null,
  mostCelsius: null,
  hotMinutes: null,
}

function saved({
  name,
  saysHeat,
}: {
  name: 'points' | 'minutes'
  saysHeat: boolean
}) {
  const answer = recorded({ name })

  return saysHeat ? answer : {
    ...answer,
    points: (answer.points as object[]).map(point => ({
      ...point,
      heat: NO_HEAT,
    })),
    hottest: null,
  }
}

const MINUTE_MS = 60_000
const HOT_AT = 13

function readingsRisingAndFalling({
  url,
  watchedMs,
}: {
  url: string
  watchedMs?: number
}) {
  const since = watchedMs === undefined ? 0 : Date.now() - watchedMs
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
  ).filter(time => time + step > since)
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
    since: starts.length ? at({ time: since }) : null,
  }
}

export interface Ran {
  id?: string
  name: string
  ref?: string
  start: string
  end?: string
  pid?: number
}

const fullRunAnswer = ({
  id,
  run,
}: {
  id: number
  run: Ran
}) => ({
  id: `run-${id}`,
  kind: null,
  ref: null,
  pid: null,
  state: run.end === undefined ? 'running' : 'ended',
  end: null,
  exitCode: null,
  cores: null,
  memory: null,
  ...run,
})

type Heat = MachineReading['heat']

type DiskSaid = 'has room' | 'nearly full' | 'not said'

function nowAnswer({ disk }: { disk: DiskSaid }) {
  const answer = recorded({ name: disk === 'nearly full' ? 'now-disk-nearly-full' : 'now' })

  return disk === 'not said' ? {
    ...answer,
    disk: {
      ...answer.disk as object,
      nearlyFullSince: undefined,
    },
  } : answer
}

export async function fakeVitals({
  history = 'points',
  watchedMs,
  saysHeat = true,
  disk = 'has room',
  battery,
}: {
  history?: 'points' | 'minutes' | 'filled'
  saysHeat?: boolean
  watchedMs?: number
  disk?: DiskSaid
  battery?: {
    percent: number
    pluggedIn: boolean
  } | null
} = {}) {
  const asked: string[] = []
  let name = 'studio'
  let heat: Heat | undefined
  let awake = true
  let held: {
    promise: Promise<void>
    longerThanMs: number
    points?: number
  } | undefined
  let keptRuns: Ran[] | undefined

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

    if (req.method === 'POST' && keptRuns) {
      const told = await readBody({ req }) as unknown as Ran
      const known = keptRuns.find(run => run.id === told.id)

      if (known) {
        Object.assign(
          known,
          told,
        )
      } else {
        keptRuns.push(told)
      }

      return answer({ body: told })
    }

    if (req.url?.startsWith('/v1/runs')) {
      const asked = new URL(
        req.url,
        'http://vitals',
      ).searchParams
      const from = asked.get('from') ?? ''
      const to = asked.get('to') ?? '~'

      return keptRuns ? answer({
        body: {
          runs: keptRuns.map((
            run,
            id,
          ) => fullRunAnswer({
            id,
            run,
          })).filter(run => run.start < to && (run.end ?? '~') > from),
        },
      }) : answer({
        status: 404,
        body: { error: 'There is no such address. GET / lists them.' },
      })
    }

    if (!req.url?.startsWith('/v1/history')) {
      const current = nowAnswer({ disk })

      if (battery !== undefined) {
        current.battery = battery
        current.at = new Date().toISOString()
      }

      return answer({
        body: {
          ...current,
          ...heat ? { heat } : {},
          name,
        },
      })
    }

    const span = new URL(
      req.url,
      'http://vitals',
    ).searchParams
    const length = Date.parse(span.get('to')!) - Date.parse(span.get('from')!)

    if (held && (length > held.longerThanMs || Number(span.get('points')) === held.points)) {
      await held.promise
    }

    return answer({
      body: {
        ...history === 'filled' ? readingsRisingAndFalling({
          url: req.url,
          watchedMs,
        }) : saved({
          name: history,
          saysHeat,
        }),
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
    keepRuns: ({ runs }: { runs: Ran[] }) => {
      keptRuns = runs
    },
    keptRuns: () => keptRuns ?? [],
    setHeat: ({
      state,
      celsius,
      hotSince = null,
    }: Omit<Heat, 'limitCelsius' | 'hotSince'> & { hotSince?: string | null }) => {
      heat = {
        state,
        celsius,
        limitCelsius: null,
        hotSince,
      }
    },
    sleep: () => {
      awake = false
    },
    wake: () => {
      awake = true
    },
    holdHistory: ({
      longerThanMs = 0,
      points,
    }: {
      longerThanMs?: number
      points?: number
    } = {}) => {
      const {
        promise,
        resolve,
      } = Promise.withResolvers<void>()
      held = {
        promise,
        longerThanMs,
        points,
      }

      return resolve
    },
  }
}

export function fakeVitalsProgram() {
  const folder = mkdtempSync(join(
    tmpdir(),
    'vitals-',
  ))
  const at = ({ name }: { name: string }) => join(
    folder,
    name,
  )
  const own = at({ name: 'othrys-vitals' })
  const installed = at({ name: 'home/bin/othrys-vitals' })
  const text = ({ file }: { file: string }) => existsSync(file) ? readFileSync(
    file,
    'utf8',
  ) : undefined

  const bring = ({ version }: { version: string }) => {
    writeFileSync(
      own,
      `#!/bin/sh
case "$1" in
--version) echo "othrys-vitals ${version}"; exit 0;;
esac
echo "$*" >> "${folder}/calls"
mkdir "${folder}/busy" || echo "$1" >> "${folder}/overlaps"
sleep 0.1
rmdir "${folder}/busy"
if [ -f "${folder}/refusal" ]; then cat "${folder}/refusal" >&2; exit 2; fi
case "$1" in
install) mkdir -p "${folder}/home/bin" && cp "$0" "${installed}.tmp" && mv "${installed}.tmp" "${installed}";;
uninstall) rm -f "${installed}";;
esac
`,
    )
    chmodSync(
      own,
      0o755,
    )
  }

  bring({ version: '0.2.0' })
  vi.stubEnv(
    'OTHRYS_VITALS_PROGRAM',
    own,
  )
  vi.stubEnv(
    'OTHRYS_VITALS_HOME',
    at({ name: 'home' }),
  )
  onTestFinished(() => void vi.unstubAllEnvs())

  return {
    bring,
    calls: () => text({ file: at({ name: 'calls' }) })?.trim()
      .split('\n') ?? [],
    overlaps: () => text({ file: at({ name: 'overlaps' }) }),
    installed: () => text({ file: installed }),
    own: () => text({ file: own }),
    refuse: ({ why }: { why: string }) => writeFileSync(
      at({ name: 'refusal' }),
      why,
    ),
    accept: () => rmSync(at({ name: 'refusal' })),
  }
}
