import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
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

function readingsRisingAndFalling({ url }: { url: string }) {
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
        ...history === 'filled' ? readingsRisingAndFalling({ url: req.url }) : recorded({ name: history }),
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
echo "$1" >> "${folder}/calls"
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
