// Runs for: apps/server/runner, apps/server/settings
import { connect, createServer, type AddressInfo } from 'node:net'
import { expect, test } from 'vitest'
import { listenForRunners } from '#runner/hub.ts'
import { runRunner } from '#runner/process.ts'
import { installedVersion } from '#cli/version.ts'
import { until } from '../setup/until.ts'
import { editSettings } from '../setup/settings-file.ts'
import { othrys, startOthrys } from '../setup/othrys.ts'

const dial = ({
  port,
  runner,
  version,
  signal,
  seen = [],
}: {
  port: number
  runner: string
  version: string
  signal: AbortSignal
  seen?: unknown[]
}) => runRunner({
  host: '127.0.0.1',
  port,
  runner,
  version,
  signal,
  reconnectMs: 20,
  onFrame: ({ frame }) => void seen.push(frame),
})

test(
  'a runner names its version in its first message and the hub answers whether it is current',
  async () => {
    const hub = await listenForRunners({
      port: 0,
      version: 'v1',
    })
    const stop = new AbortController()
    const same: unknown[] = []
    const other: unknown[] = []

    try {
      const running = [
        dial({
          port: hub.port,
          runner: 'a',
          version: 'v1',
          signal: stop.signal,
          seen: same,
        }),
        dial({
          port: hub.port,
          runner: 'b',
          version: 'v0',
          signal: stop.signal,
          seen: other,
        }),
      ]

      await until({
        what: 'both runners',
        check: () => hub.runners().length === 2 || undefined,
      })
      expect(hub.runners().map(({
        id,
        current,
      }) => [
        id,
        current,
      ])
        .sort()).toEqual([
        [
          'a',
          true,
        ],
        [
          'b',
          false,
        ],
      ])
      await until({
        what: 'both welcomes',
        check: () => (same.length > 0 && other.length > 0) || undefined,
      })
      expect(same[0]).toMatchObject({
        type: 'welcome',
        current: true,
      })
      expect(other[0]).toMatchObject({
        type: 'welcome',
        current: false,
      })
      stop.abort()
      await Promise.all(running)
    } finally {
      stop.abort()
      await hub.close()
    }
  },
)

test(
  'a runner dials again after the link drops, and a link that sends no hello is closed',
  async () => {
    const hub = await listenForRunners({
      port: 0,
      version: 'v1',
    })
    const stop = new AbortController()

    try {
      const running = dial({
        port: hub.port,
        runner: 'a',
        version: 'v1',
        signal: stop.signal,
      })
      const first = await until({
        what: 'the runner',
        check: () => hub.runners()[0],
      })
      first.link.close()
      const second = await until({
        what: 'the runner dialling again',
        check: () => hub.runners().find(runner => runner !== first),
      })
      expect(second.id).toBe('a')
      stop.abort()
      await running

      const stranger = connect({
        host: '127.0.0.1',
        port: hub.port,
      })
      stranger.write('not a runner\n')
      await new Promise(resolve => stranger.once(
        'close',
        resolve,
      ))
      expect(hub.runners()).toEqual([])

      const wrongFirstFrame = connect({
        host: '127.0.0.1',
        port: hub.port,
      })
      wrongFirstFrame.write(`${JSON.stringify({ type: 'ping' })}\n${JSON.stringify({
        type: 'hello',
        runner: 'late',
        version: 'v1',
      })}\n`)
      await new Promise(resolve => wrongFirstFrame.once(
        'close',
        resolve,
      ))
      expect(hub.runners()).toEqual([])
    } finally {
      stop.abort()
      await hub.close()
    }
  },
)

test(
  'othrys runner start refuses a hub address without a usable port',
  async () => {
    for (const hub of [
      '127.0.0.1',
      '127.0.0.1:0',
      '127.0.0.1:65536',
    ]) {
      const refused = await othrys({
        args: [
          'runner',
          'start',
          '--hub',
          hub,
          '--json',
        ],
        env: process.env,
      })
      expect(refused.status).toBe(2)
      expect(JSON.parse(refused.stderr)).toMatchObject({ code: 'VALIDATION_ERROR' })
      expect(refused.stdout).toBe('')
    }
  },
)

test(
  'the server opens its runner door on the port the runnerPort setting names',
  async () => {
    const free = createServer()
    await new Promise<void>(resolve => free.listen(
      0,
      '127.0.0.1',
      resolve,
    ))
    const { port } = free.address() as AddressInfo
    await new Promise(resolve => free.close(resolve))
    const othrys = await startOthrys()
    const stop = new AbortController()
    const seen: unknown[] = []

    try {
      await othrys.restart({
        whileStopped: () => editSettings({
          change: ({ document }) => {
            Object.assign(
              document.global,
              { runnerPort: port },
            )
          },
        }),
      })
      const running = dial({
        port,
        runner: 'mac',
        version: installedVersion(),
        signal: stop.signal,
        seen,
      })
      await until({
        what: 'the welcome',
        check: () => seen[0],
      })
      expect(seen[0]).toMatchObject({
        type: 'welcome',
        current: true,
      })
      stop.abort()
      await running
    } finally {
      stop.abort()
      await othrys.stop()
    }
  },
)
