// Runs for: apps/server/app, apps/server/cli/version.ts, apps/server/connection, apps/server/store, apps/server/upgrade
import * as processIdentity from '#store/process-identity.ts'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { expect, onTestFinished, test, vi } from 'vitest'
import { claimServer, infoPath } from '#app/server-state.ts'
import { startServer } from '#app/server-daemon.ts'
import { othrys, parsed, startOthrys, until } from '../setup/othrys.ts'

const EARLY_ANSWER_WINDOW_MS = 1000

const mount = vi.hoisted(() => ({
  blocked: false,
  entered: () => {},
  wait: Promise.resolve(),
  delayClose: false,
  closeEntered: () => {},
  closeWait: Promise.resolve(),
  closes: 0,
}))
vi.mock(
  '#app/server.ts',
  async () => {
    const original = await vi.importActual<typeof import('#app/server.ts')>('#app/server.ts')

    return {
      ...original,
      mountOwnedTitan: async ({ ...options }: Parameters<typeof original.mountOwnedTitan>[0]) => {
        if (mount.blocked && options.titanId === 'another') {
          mount.entered()
          await mount.wait
        }

        const loaded = await original.mountOwnedTitan(options)

        if (!mount.delayClose || options.titanId !== 'another') {
          return loaded
        }

        return {
          ...loaded,
          close: async ({ ...closeOptions } = {}) => {
            mount.closes++
            mount.closeEntered()
            await mount.closeWait
            await loaded.close(closeOptions)
          },
        }
      },
    }
  },
)

test(
  'the named Titan becomes ready while another Titan is still restoring',
  async () => {
    const app = await startOthrys()
    await app.titan({ id: 'another' })
    await app.stop()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    mount.blocked = true
    mount.entered = entered.resolve
    mount.wait = release.promise
    const starting = startServer({ port: 0 })

    try {
      await entered.promise
      expect(existsSync(infoPath())).toBe(true)
      const info = JSON.parse(readFileSync(
        infoPath(),
        'utf8',
      )) as { port: number }
      const response = await fetch(`http://127.0.0.1:${info.port}/health`)
      expect(response.status).toBe(200)
      const health = await response.json() as { titans: string[] }
      expect(health.titans).toContain('default')
      expect(health.titans).not.toContain('another')
    } finally {
      release.resolve()
      const server = await starting
      mount.blocked = false
      await server.close()
    }
  },
)

test(
  'shutdown closes a restoring Titan once and waits for its cleanup before releasing the home',
  async () => {
    const app = await startOthrys()
    await app.titan({ id: 'another' })
    await app.stop()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const closeEntered = Promise.withResolvers<void>()
    const closeRelease = Promise.withResolvers<void>()
    mount.blocked = true
    mount.entered = entered.resolve
    mount.wait = release.promise
    mount.delayClose = true
    mount.closes = 0
    mount.closeEntered = closeEntered.resolve
    mount.closeWait = closeRelease.promise
    const server = await startServer({ port: 0 })
    await entered.promise
    const closing = server.close()

    try {
      release.resolve()
      await closeEntered.promise
      expect(existsSync(join(
        process.env.OTHRYS_HOME!,
        'server.lock',
      ))).toBe(true)
    } finally {
      release.resolve()
      closeRelease.resolve()
      await closing
      mount.blocked = false
      mount.delayClose = false
    }

    expect(mount.closes).toBe(1)
    expect(existsSync(join(
      process.env.OTHRYS_HOME!,
      'server.lock',
    ))).toBe(false)
  },
)

test(
  'a message sent right after a restart waits for its Titan to be restored',
  async () => {
    const app = await startOthrys()
    onTestFinished(app.stop)
    const titan = await app.titan({ id: 'another' })
    await titan.startTask({ key: 'waiting' })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    mount.entered = entered.resolve
    mount.wait = release.promise
    await app.restart({
      whileStopped: () => {
        mount.blocked = true
      },
    })
    await entered.promise
    const sending = othrys({
      args: [
        'send',
        '--task',
        'waiting',
        '--text',
        'Still there?',
        '--titan',
        titan.id,
        '--json',
      ],
      env: { ...process.env },
    })

    try {
      const answeredBeforeRestore = await Promise.race([
        sending.then(() => true),
        setTimeout(
          EARLY_ANSWER_WINDOW_MS,
          false,
        ),
      ])
      expect(answeredBeforeRestore).toBe(false)
    } finally {
      mount.blocked = false
      release.resolve()
    }

    expect(parsed(await sending)).toMatchObject({ reply: { state: 'delivered' } })
  },
)

test(
  'a command gives up with a clear error when its Titan is never restored',
  async () => {
    const app = await startOthrys()
    const titan = await app.titan({ id: 'another' })
    await app.stop()
    const release = Promise.withResolvers<void>()
    mount.blocked = true
    mount.wait = release.promise
    const server = await startServer({
      port: 0,
      commandRestoreTimeoutMs: 50,
    })

    try {
      const run = await othrys({
        args: [
          'titan',
          'messages',
          '--titan',
          titan.id,
          '--json',
        ],
        env: { ...process.env },
      })
      expect(JSON.parse(run.stderr)).toMatchObject({
        code: 'NOT_RUNNING',
        error: expect.stringContaining('still being restored'),
      })
    } finally {
      mount.blocked = false
      release.resolve()
      await server.close()
    }
  },
)

test(
  'the startup lock names a blocking process and recovers when it crashes',
  async () => {
    const module = pathToFileURL(join(
      import.meta.dirname,
      '../../dist/app/server-state.js',
    )).href
    const holder = spawn(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `import { claimServer } from ${JSON.stringify(module)}
import { readSync } from 'node:fs'
const release = await claimServer({ prepare: () => {
  process.stdout.write('locked\\n')
  readSync(0, Buffer.alloc(1), 0, 1, null)
}})
release()
`,
      ],
      {
        env: { ...process.env },
        stdio: [
          'pipe',
          'pipe',
          'pipe',
        ],
      },
    )
    onTestFinished(() => {
      holder.kill('SIGKILL')
    })
    await Promise.race([
      once(
        holder.stdout!,
        'data',
      ),
      once(
        holder,
        'exit',
      ).then(() => {
        throw new Error('Startup lock holder exited before acquiring the lock')
      }),
    ])
    await expect(claimServer()).rejects.toThrowError(expect.objectContaining({
      code: 'SERVER_STARTING',
      message: expect.stringContaining(`Othrys process ${holder.pid}`),
    }))
    const refused = spawnSync(
      process.execPath,
      [
        join(
          import.meta.dirname,
          '../../dist/cli/othrys.js',
        ),
        'serve',
        '--json',
      ],
      { encoding: 'utf8' },
    )
    expect(refused.status).toBe(1)
    expect(refused.stdout).toBe('')
    expect(JSON.parse(refused.stderr)).toMatchObject({
      code: 'SERVER_STARTING',
      error: expect.stringContaining(`Othrys process ${holder.pid}`),
    })
    const stopped = once(
      holder,
      'exit',
    )
    holder.kill('SIGKILL')
    await stopped
    const release = await claimServer()
    release()
  },
)

test(
  'concurrent claims in one process wait for the pending process check without a SQLite refusal',
  async () => {
    const currentIdentity = 'current process identity'
    const gate = Promise.withResolvers<string>()
    let held = false
    const identity = vi.spyOn(
      processIdentity,
      'processStart',
    )
      .mockResolvedValue(currentIdentity)
      .mockImplementationOnce(async () => currentIdentity)
      .mockImplementationOnce(() => {
        held = true

        return gate.promise
      })
    writeFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'server.lock',
      ),
      JSON.stringify({
        pid: process.pid,
        processStart: 'stale process identity',
      }),
    )
    const first = claimServer()
    const claims = [first]
    void first.catch(() => {})

    try {
      await until({
        what: 'the first claim to hold its asynchronous identity check',
        check: () => held,
      })
      claims.push(claimServer())
      setImmediate(() => gate.resolve(currentIdentity))
      const results = await Promise.allSettled(claims)
      expect(results[0]?.status).toBe('fulfilled')
      expect(results[1]).toMatchObject({
        status: 'rejected',
        reason: { code: 'ALREADY_RUNNING' },
      })
    } finally {
      gate.resolve(currentIdentity)

      for (const result of await Promise.allSettled(claims)) {
        if (result.status === 'fulfilled') {
          result.value()
        }
      }

      identity.mockRestore()
    }
  },
)
