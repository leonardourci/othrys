// Runs for: apps/server/cli/version-name.ts, apps/server/cli/version.ts, apps/server/upgrade, apps/web/src/upgrade
// Holds: preserves the current runtime and runtimes in use, reclaims them after their processes exit without another server restart, and protects concurrent activation and live upgrades.
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { activatePendingBuild, activeBuildDirectory, finishCheckoutBuild, pendingBuild, prepareActivation, reclaimInactiveBuilds, recoverPendingBuild } from '#upgrade/pending.ts'
import { startOthrys, until } from '../setup/othrys.ts'

const scan = vi.hoisted(() => ({
  pids: [] as number[],
  afterPointerRead: undefined as (() => void) | undefined,
  afterProcessScan: undefined as (() => void) | undefined,
}))

vi.mock(
  '#app/run-process.ts',
  async () => {
    const real = await vi.importActual<typeof import('#app/run-process.ts')>('#app/run-process.ts')

    return {
      ...real,
      runFile: async ({
        command,
        args,
        ...request
      }: Parameters<typeof real.runFile>[0]) => {
        const pids = command === '/bin/ps' && args[0] === '-axww' ? scan.pids : undefined
        const result = await real.runFile({
          ...request,
          command,
          args: pids ? [
            '-ww',
            '-p',
            pids.join(','),
            ...args.slice(1),
          ] : args,
        })

        if (pids) {
          const after = scan.afterProcessScan
          scan.afterProcessScan = undefined
          after?.()
        }

        return result
      },
    }
  },
)

vi.mock(
  'node:fs',
  async () => {
    const real = await vi.importActual<typeof import('node:fs')>('node:fs')

    return {
      ...real,
      // eslint-disable-next-line othrys/object-params -- Node owns the argument signature.
      readFileSync: (...invocation: unknown[]) => {
        const value = Reflect.apply(
          real.readFileSync,
          undefined,
          invocation,
        )
        const afterRead = scan.afterPointerRead

        if (afterRead && String(invocation[0]).endsWith('/active-build.json')) {
          scan.afterPointerRead = undefined
          afterRead()
        }

        return value
      },
    }
  },
)

test(
  'runtime reclamation protects active, live and concurrently activated builds, and keeps no previous build',
  async () => {
    const root = join(
      process.env.TMPDIR!,
      'runtime-retention',
    )
    mkdirSync(
      join(
        root,
        'dist',
      ),
      { recursive: true },
    )
    const pending = pendingBuild({ root })

    const activate = ({ digit }: { digit: string }) => {
      const commit = digit.repeat(40)
      mkdirSync(
        join(
          pending,
          'dist/ui',
        ),
        { recursive: true },
      )
      mkdirSync(
        join(
          pending,
          'source/node_modules',
        ),
        { recursive: true },
      )
      writeFileSync(
        join(
          pending,
          'dist/version.json',
        ),
        JSON.stringify({ commit }),
      )
      prepareActivation({
        root,
        commit,
      })
      const ready = readFileSync(join(
        pending,
        'ready.json',
      ))
      activatePendingBuild({ root })

      return {
        directory: activeBuildDirectory({ root })!,
        ready,
      }
    }

    const command = activate({ digit: '1' })
    const cwd = activate({ digit: '2' })
    const unused = activate({ digit: '3' })
    const previous = activate({ digit: '4' })
    const current = activate({ digit: '5' })
    mkdirSync(pending)
    writeFileSync(
      join(
        pending,
        'ready.json',
      ),
      current.ready,
    )
    recoverPendingBuild({ root })

    const hold = async ({
      args = [],
      cwd,
    }: {
      args?: string[]
      cwd: string
    }) => {
      const child = spawn(
        process.execPath,
        [
          '--eval',
          "process.stdin.resume(); process.stdout.write('ready\\n')",
          '--',
          ...args,
        ],
        {
          cwd,
          stdio: [
            'pipe',
            'pipe',
            'inherit',
          ],
        },
      )
      const closed = once(
        child,
        'close',
      )
      onTestFinished(() => {
        child.stdin.end()

        return closed.then(() => {})
      })
      await Promise.race([
        once(
          child.stdout,
          'data',
        ),
        closed.then(() => {
          throw new Error('The runtime holder exited before reporting readiness.')
        }),
      ])

      return {
        pid: child.pid!,
        stop: async () => {
          child.stdin.end()
          await closed
        },
      }
    }

    const byCommand = await hold({
      cwd: root,
      args: [
        join(
          command.directory,
          'source/node_modules',
        ),
      ],
    })
    const byDirectory = await hold({
      cwd: join(
        cwd.directory,
        'source',
      ),
    })
    const killedUpgrade = join(
      root,
      `.othrys-build-${spawnSync('true').pid}-killed`,
    )
    mkdirSync(killedUpgrade)
    const byLeftBuild = await hold({ cwd: killedUpgrade })
    scan.pids = [
      process.pid,
      byCommand.pid,
      byDirectory.pid,
      byLeftBuild.pid,
    ]
    await reclaimInactiveBuilds({ root })
    expect(existsSync(unused.directory)).toBe(false)
    expect(existsSync(previous.directory)).toBe(false)
    expect(existsSync(killedUpgrade)).toBe(true)

    for (const { directory } of [
      command,
      cwd,
      current,
    ]) {
      expect(existsSync(join(
        directory,
        'source/node_modules',
      ))).toBe(true)
    }

    await Promise.all([
      byCommand.stop(),
      byDirectory.stop(),
      byLeftBuild.stop(),
    ])
    scan.pids = [process.pid]
    const next = activate({ digit: '6' })
    await reclaimInactiveBuilds({ root })
    expect(existsSync(killedUpgrade)).toBe(false)
    expect(existsSync(command.directory)).toBe(false)
    expect(existsSync(cwd.directory)).toBe(false)
    expect(existsSync(previous.directory)).toBe(false)
    expect(existsSync(current.directory)).toBe(false)
    expect(activeBuildDirectory({ root })).toBe(next.directory)
    let concurrentlyActivated = ''

    scan.afterPointerRead = () => {
      concurrentlyActivated = activate({ digit: '7' }).directory
    }

    await reclaimInactiveBuilds({ root })
    expect(activeBuildDirectory({ root })).toBe(concurrentlyActivated)
    expect(existsSync(concurrentlyActivated)).toBe(true)
    expect(existsSync(next.directory)).toBe(true)
    const final = activate({ digit: '8' })
    await reclaimInactiveBuilds({ root })
    expect(existsSync(next.directory)).toBe(false)
    expect(existsSync(concurrentlyActivated)).toBe(false)
    expect(existsSync(final.directory)).toBe(true)
    activate({ digit: '9' })
    let activatedDuringScan = ''

    scan.afterProcessScan = () => {
      activatedDuringScan = activate({ digit: 'a' }).directory
    }

    await reclaimInactiveBuilds({ root })
    expect(activeBuildDirectory({ root })).toBe(activatedDuringScan)
    expect(existsSync(concurrentlyActivated)).toBe(false)
    expect(existsSync(final.directory)).toBe(true)

    await reclaimInactiveBuilds({ root })
    expect(existsSync(final.directory)).toBe(false)
    expect(existsSync(activatedDuringScan)).toBe(true)

    finishCheckoutBuild({ root })
    await reclaimInactiveBuilds({ root })
    expect(existsSync(activatedDuringScan)).toBe(false)
  },
)

test(
  'a started server removes an old build and what a killed upgrade left, but not the upgrade another process runs',
  async () => {
    const root = join(
      process.env.TMPDIR!,
      'server-start-retention',
    )
    const old = 'dist.build.0a0a0a0a-0000-4000-8000-000000000001'
    const previous = 'dist.build.0b0b0b0b-0000-4000-8000-000000000002'
    const active = 'dist.build.0c0c0c0c-0000-4000-8000-000000000003'
    const killedUpgrade = `.othrys-build-${spawnSync('true').pid}-killed`
    const otherUpgrade = `.othrys-build-${process.ppid}-runs`

    for (const name of [
      'dist',
      old,
      previous,
      active,
      killedUpgrade,
      otherUpgrade,
    ]) {
      mkdirSync(
        join(
          root,
          name,
        ),
        { recursive: true },
      )
    }

    writeFileSync(
      join(
        root,
        'dist/active-build.json',
      ),
      JSON.stringify({
        commit: 'a'.repeat(40),
        directory: active,
        previous,
      }),
    )
    const holder = spawn(
      process.execPath,
      [
        '--eval',
        "process.stdin.resume(); process.stdout.write('ready\\n')",
      ],
      {
        cwd: join(
          root,
          previous,
        ),
      },
    )
    const holderClosed = once(
      holder,
      'close',
    )
    onTestFinished(async () => {
      holder.stdin!.end()
      await holderClosed
    })
    await once(
      holder.stdout!,
      'data',
    )
    scan.pids = [
      process.pid,
      holder.pid!,
    ]
    const isThere = ({ name }: { name: string }) => existsSync(join(
      root,
      name,
    ))

    const othrys = await startOthrys({
      upgradeRoot: root,
      diskCleanupMs: 50,
    })
    await until({
      what: 'the old build and the killed upgrade to go',
      check: () => !isThere({ name: old }) && !isThere({ name: killedUpgrade }),
    })
    expect(isThere({ name: previous })).toBe(true)
    expect(isThere({ name: active })).toBe(true)
    expect(isThere({ name: otherUpgrade })).toBe(true)

    holder.stdin!.end()
    await holderClosed
    scan.pids = [process.pid]
    await until({
      what: 'the previous build to go after its process ends, without restarting',
      check: () => !isThere({ name: previous }),
    })

    mkdirSync(join(
      root,
      old,
    ))
    await until({
      what: 'the running server to reclaim another unused build without restarting',
      check: () => !isThere({ name: old }),
    })
    expect(isThere({ name: active })).toBe(true)
    await othrys.stop()
  },
)
