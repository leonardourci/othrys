import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, onTestFinished, test, vi } from 'vitest'
import { activatePendingBuild, activeBuildDirectory, pendingBuild, prepareActivation, reclaimInactiveBuilds, recoverPendingBuild } from '#upgrade/pending.ts'

const scan = vi.hoisted(() => ({ pids: [] as number[] }))

vi.mock(
  'node:child_process',
  async () => {
    const real = await vi.importActual<typeof import('node:child_process')>('node:child_process')

    return {
      ...real,
      execFileSync: (...invocation: unknown[]) => {
        const [
          command,
          args,
          options,
        ] = invocation

        if (!Array.isArray(args) || args[0] !== '-axww') {
          return Reflect.apply(
            real.execFileSync,
            undefined,
            invocation,
          )
        }

        const processArgs = [
          '-ww',
          '-p',
          scan.pids.join(','),
          ...args.slice(1),
        ]

        return Reflect.apply(
          real.execFileSync,
          undefined,
          [
            command,
            processArgs,
            options,
          ],
        )
      },
    }
  },
)

test(
  'reclamation keeps two activated builds and retries older builds held by live processes',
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
    scan.pids = [
      process.pid,
      byCommand.pid,
      byDirectory.pid,
    ]
    reclaimInactiveBuilds({ root })
    expect(existsSync(unused.directory)).toBe(false)

    for (const { directory } of [
      command,
      cwd,
      previous,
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
    ])
    scan.pids = [process.pid]
    const next = activate({ digit: '6' })
    reclaimInactiveBuilds({ root })
    expect(existsSync(command.directory)).toBe(false)
    expect(existsSync(cwd.directory)).toBe(false)
    expect(existsSync(previous.directory)).toBe(false)
    expect(existsSync(current.directory)).toBe(true)
    expect(activeBuildDirectory({ root })).toBe(next.directory)
  },
)
