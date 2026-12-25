// Runs for: apps/desktop, apps/mobile, apps/server/setup, scripts/desktop
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { startDesktop } from '#setup/desktop.ts'
import { serviceFile } from '#setup/service.ts'
import { infoPath } from '#core/server-state.ts'

const clock = vi.hoisted(() => ({ elapsed: 0 }))

vi.mock(
  'node:timers/promises',
  async () => ({
    ...await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises'),
    // eslint-disable-next-line othrys/object-params -- Node owns the timer signature.
    setTimeout: async (milliseconds: number) => {
      clock.elapsed += milliseconds
    },
  }),
)

test(
  'desktop startup probes after the last polling pause and bounds a failed start',
  async () => {
    const bin = join(
      homedir(),
      'startup-bin',
    )
    mkdirSync(bin)
    writeFileSync(
      join(
        bin,
        'launchctl',
      ),
      '#!/bin/sh\nexit 0\n',
      { mode: 0o755 },
    )
    const service = serviceFile({ platform: 'darwin' })
    mkdirSync(
      dirname(service.path),
      { recursive: true },
    )
    writeFileSync(
      service.path,
      'existing service',
    )
    let readyAfter = 120_000
    const http = createServer((
      _request,
      response,
    ) => {
      response.setHeader(
        'Content-Type',
        'application/json',
      )
      response.end(JSON.stringify({
        pid: clock.elapsed >= readyAfter ? process.ppid : -1,
        titans: ['default'],
      }))
    })
    await new Promise<void>(resolve => http.listen(
      0,
      '127.0.0.1',
      resolve,
    ))
    const port = (http.address() as { port: number }).port
    writeFileSync(
      infoPath(),
      JSON.stringify({
        pid: process.ppid,
        port,
      }),
    )

    vi.stubEnv(
      'PATH',
      `${bin}:${process.env.PATH}`,
    )

    try {
      const result = await startDesktop({
        platform: 'darwin',
        node: '/unused',
        cli: '/unused',
      })
      expect(result.url).toBe(`http://127.0.0.1:${port}/titan/default/`)
      expect(result.installed).toBe(false)
      expect(result.owned).toBe(false)
      readyAfter = Infinity
      clock.elapsed = 0
      await expect(startDesktop({
        platform: 'darwin',
        node: '/unused',
        cli: '/unused',
      })).rejects.toThrow('Othrys did not start')
      expect(clock.elapsed).toBe(120_000)
    } finally {
      vi.unstubAllEnvs()
      await new Promise<void>(resolve => http.close(() => resolve()))
    }
  },
)
