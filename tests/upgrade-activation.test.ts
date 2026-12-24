import { fakeGithubTools } from './setup/github.ts'
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect, onTestFinished, test, vi } from 'vitest'
import { activeBuildDirectory, activatePendingBuild, pendingBuild, prepareActivation, reclaimInactiveBuilds } from '#upgrade/pending.ts'
import { runUpgrade } from '#upgrade/runner.ts'
import { RUNTIME_LAYOUT } from '#upgrade/artifacts.ts'
import { sqlite } from '#store/sqlite.ts'
import { until } from './setup/until.ts'
import { git, upgradeFolder } from './setup/upgrade.ts'

const processScan = vi.hoisted(() => ({ pids: undefined as number[] | undefined }))

vi.mock(
  '#core/run-process.ts',
  async () => {
    const real = await vi.importActual<typeof import('#core/run-process.ts')>('#core/run-process.ts')

    return {
      ...real,
      runFile: ({
        command,
        args,
        ...request
      }: Parameters<typeof real.runFile>[0]) => {
        const pids = command === '/bin/ps' && args[0] === '-axww' ? processScan.pids : undefined

        return real.runFile({
          ...request,
          command,
          args: pids ? [
            '-ww',
            '-p',
            pids.join(','),
            ...args.slice(1),
          ] : args,
        })
      },
    }
  },
)

const execute = promisify(execFile)
const repository = join(
  import.meta.dirname,
  '..',
)

test.each([
  {
    prebuilt: true,
    recovery: 'clean',
  },
  {
    prebuilt: false,
    recovery: 'clean',
  },
  {
    prebuilt: true,
    recovery: 'moved-output',
  },
  {
    prebuilt: true,
    recovery: 'stale-identity',
  },
  {
    prebuilt: true,
    recovery: 'simultaneous-start',
  },
  {
    prebuilt: true,
    recovery: 'legacy-claim',
  },
  {
    prebuilt: true,
    recovery: 'active-format',
  },
  {
    prebuilt: true,
    recovery: 'two-homes',
  },
  {
    prebuilt: true,
    recovery: 'retention',
  },
  {
    prebuilt: true,
    recovery: 'failed-retry',
  },
])(
  'server and served UI switch together at restart (prebuilt: $prebuilt, recovery: $recovery)',
  async ({
    prebuilt,
    recovery,
  }) => {
    const root = join(
      process.env.TMPDIR!,
      `activation-${prebuilt}-${recovery}`,
    )
    mkdirSync(root)
    const folder = upgradeFolder({
      root,
      initialFiles: {
        'setup/config/titan-dispatch.example.json': readFileSync(
          join(
            repository,
            'setup/config/titan-dispatch.example.json',
          ),
          'utf8',
        ),
        'setup/config/titan-accounts.example.json': readFileSync(
          join(
            repository,
            'setup/config/titan-accounts.example.json',
          ),
          'utf8',
        ),
      },
    })
    const home = join(
      root,
      'home',
    )
    mkdirSync(home)
    const payload = join(
      root,
      'payload',
    )
    mkdirSync(payload)

    for (const destination of [
      folder.install,
      payload,
    ]) {
      cpSync(
        join(
          repository,
          'dist',
        ),
        join(
          destination,
          'dist',
        ),
        { recursive: true },
      )
    }

    cpSync(
      join(
        repository,
        'package.json',
      ),
      join(
        folder.install,
        'package.json',
      ),
    )
    const installedModules = join(
      folder.install,
      'node_modules',
    )
    const testModules = join(
      repository,
      'node_modules',
    )
    mkdirSync(installedModules)

    for (const name of readdirSync(testModules)) {
      symlinkSync(
        join(
          testModules,
          name,
        ),
        join(
          installedModules,
          name,
        ),
      )
    }

    writeFileSync(
      join(
        folder.install,
        'dist/ui/index.html',
      ),
      '<h1>Old runtime</h1>',
    )
    writeFileSync(
      join(
        payload,
        'dist/ui/index.html',
      ),
      '<h1>New runtime</h1>',
    )

    for (const [
      output,
      version,
    ] of [
        [
          folder.install,
          'old',
        ],
        [
          payload,
          'new',
        ],
      ]) {
      const entry = join(
        output,
        'dist/cli/othrys.js',
      )
      const launcher = readFileSync(
        entry,
        'utf8',
      )
      writeFileSync(
        entry,
        launcher.replace(
          /const \{[^}]*installedVersion[^}]*\} =/,
          "if (process.env.OTHRYS_TEST_DEPENDENCY) console.log((await import('upgrade-runtime-value')).default)\n$&",
        ).replace(
          /await import\(['"]\.\/main\.js['"]\)/,
          `if (process.argv.includes('serve')) writeRuntime()
await import('./main.js')
function writeRuntime() {
  const { writeFileSync } = process.getBuiltinModule('node:fs')
  writeFileSync(process.env.OTHRYS_HOME + '/served-runtime', '${version}')
}`,
        ),
      )

      if (version === 'old') {
        const dependency = join(
          installedModules,
          'upgrade-runtime-value',
        )
        mkdirSync(
          dependency,
          { recursive: true },
        )
        writeFileSync(
          join(
            dependency,
            'index.js',
          ),
          "module.exports = 'old dependency'\n",
        )
      }
    }

    if (recovery === 'legacy-claim') {
      const entry = join(
        payload,
        'dist/cli/othrys.js',
      )
      const legacyClaim = `
if (process.argv.includes('serve')) {
  const fs = await import('node:fs')
  const path = process.env.OTHRYS_HOME + '/server.lock'
  if (fs.existsSync(path) && JSON.parse(fs.readFileSync(path, 'utf8')).pid === process.pid) {
    throw new Error('The older runtime cannot inherit a launcher server claim')
  }
}
`
      writeFileSync(
        entry,
        readFileSync(
          entry,
          'utf8',
        ).replace(
          '\n',
          `\n${legacyClaim}`,
        ),
      )
    }

    const activeFormat = recovery === 'active-format'

    if (activeFormat) {
      mkdirSync(
        join(
          folder.authorCheckout,
          'server/store',
        ),
        { recursive: true },
      )
      mkdirSync(
        join(
          payload,
          'dist/store',
        ),
        { recursive: true },
      )
      writeFileSync(
        join(
          payload,
          'dist/store/home-format.json',
        ),
        JSON.stringify({ version: 3 }),
      )
    }

    const commit = folder.publish({
      files: {
        'build.sh': `rm -rf dist\ncp -R '${payload}/dist' dist\n`,
        'install.sh': `mkdir -p node_modules/upgrade-runtime-value
echo "module.exports = 'target dependency'" > node_modules/upgrade-runtime-value/index.js
`,
        ...(activeFormat ? { 'server/store/home-format.json': JSON.stringify({ version: 3 }) } : {}),
      },
      message: 'new runtime',
    })
    writeFileSync(
      join(
        payload,
        'dist/version.json',
      ),
      JSON.stringify({
        label: 'v0.3.1-canary.1',
        commit,
      }),
    )
    const archive = join(
      payload,
      'othrys-server.tar.gz',
    )
    execFileSync(
      'tar',
      [
        '-czf',
        archive,
        '-C',
        payload,
        'dist',
      ],
    )
    writeFileSync(
      join(
        payload,
        'othrys-server.json',
      ),
      JSON.stringify({
        commit,
        runtimeLayout: RUNTIME_LAYOUT,
        sha256: createHash('sha256').update(readFileSync(archive))
          .digest('hex'),
      }),
    )
    const assets = join(
      root,
      'assets',
    )
    mkdirSync(assets)

    for (const name of [
      'othrys-server.tar.gz',
      'othrys-server.json',
    ]) {
      cpSync(
        join(
          payload,
          name,
        ),
        join(
          assets,
          name,
        ),
      )
    }

    const config = join(
      root,
      'github.json',
    )
    writeFileSync(
      config,
      JSON.stringify({
        commit,
        assets,
        calls: join(
          root,
          'calls.jsonl',
        ),
        ...prebuilt ? {} : { runs: [] },
      }),
    )
    Object.assign(
      process.env,
      fakeGithubTools({ ghAxi: 'upgrade-gh-axi.mjs' }),
    )
    process.env.OTHRYS_FAKE_UPGRADE_ARTIFACT = config
    const env = {
      ...process.env,
      OTHRYS_HOME: home,
    }
    const cli = join(
      folder.install,
      'dist/cli/othrys.js',
    )
    const dependencyVersion = () => execFileSync(
      process.execPath,
      [
        cli,
        '--version',
      ],
      {
        env: {
          ...env,
          OTHRYS_TEST_DEPENDENCY: '1',
        },
        encoding: 'utf8',
      },
    ).trim()

    const info = () => {
      const path = join(
        home,
        'server.json',
      )

      return existsSync(path) ? JSON.parse(readFileSync(
        path,
        'utf8',
      )) as {
        pid: number
        port: number
      } : undefined
    }

    const child = spawn(
      process.execPath,
      [
        cli,
        'serve',
        '--port',
        '0',
      ],
      {
        env,
        stdio: 'ignore',
      },
    )
    const children = [child]
    onTestFinished(async () => {
      for (const pid of new Set([
        ...children.map(child => child.pid),
        info()?.pid,
      ])) {
        if (!pid) {
          continue
        }

        try {
          process.kill(
            pid,
            'SIGTERM',
          )
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            throw error
          }
        }
      }

      await until({
        what: 'the isolated server to stop',
        check: () => !info(),
      })
    })
    const initial = await until({
      what: 'the isolated old server to answer',
      check: async () => {
        const current = info()

        if (!current) {
          return undefined
        }

        try {
          return (await fetch(`http://127.0.0.1:${current.port}/health`)).ok ? current : undefined
        } catch {
          return undefined
        }
      },
    })
    const page = () => fetch(`http://127.0.0.1:${info()?.port ?? initial.port}/`).then(response => response.text())
    expect(await page()).toContain('Old runtime')
    expect(dependencyVersion()).toContain('old dependency')

    if (activeFormat) {
      const previousHome = process.env.OTHRYS_HOME
      process.env.OTHRYS_HOME = home
      const marker = join(
        home,
        'home-format.json',
      )
      writeFileSync(
        marker,
        JSON.stringify({ version: 4 }),
      )

      try {
        const refused = await runUpgrade({
          root: folder.install,
          channel: 'canary',
        })
        expect(refused).toMatchObject({
          state: 'failed',
          failed: 'pull',
          error: expect.stringContaining('newer canary'),
        })
        expect(folder.head()).toBe(folder.first)
        expect(activeBuildDirectory({ root: folder.install })).toBeUndefined()
        expect(existsSync(join(
          folder.install,
          '.othrys-upgrade',
        ))).toBe(false)
        expect(existsSync(join(
          root,
          'calls.jsonl',
        ))).toBe(false)
        expect(info()?.pid).toBe(initial.pid)
        expect(await page()).toContain('Old runtime')
      } finally {
        if (previousHome === undefined) {
          delete process.env.OTHRYS_HOME
        } else {
          process.env.OTHRYS_HOME = previousHome
        }

        writeFileSync(
          marker,
          JSON.stringify({ version: 2 }),
        )
      }
    }

    const result = await runUpgrade({
      root: folder.install,
      channel: 'canary',
    })
    expect(
      result,
      JSON.stringify(result),
    ).toMatchObject({
      state: 'upgraded',
      to: commit,
    })
    expect(info()?.pid).toBe(initial.pid)
    expect(await page()).toContain('Old runtime')
    expect(dependencyVersion()).toContain('old dependency')

    if (recovery === 'failed-retry') {
      const retry = folder.publish({
        files: { 'retry.txt': 'new upgrade target' },
        message: 'retry upgrade',
      })
      writeFileSync(
        config,
        JSON.stringify({
          commit: retry,
          assets,
          calls: join(
            root,
            'calls.jsonl',
          ),
          downloadError: true,
        }),
      )
      expect(await runUpgrade({
        root: folder.install,
        channel: 'canary',
      })).toMatchObject({
        state: 'failed',
        failed: 'build',
        rolledBack: true,
      })
      expect(folder.head()).toBe(commit)
      expect(info()?.pid).toBe(initial.pid)
      expect(await page()).toContain('Old runtime')
      expect(dependencyVersion()).toContain('old dependency')
    }

    if (recovery === 'two-homes') {
      const incompatibleHome = join(
        root,
        'incompatible-home',
      )
      mkdirSync(incompatibleHome)
      const launcherOnlyFormat = JSON.stringify({ version: 3 })
      writeFileSync(
        join(
          incompatibleHome,
          'home-format.json',
        ),
        launcherOnlyFormat,
      )
      writeFileSync(
        join(
          folder.install,
          'dist/store/home-format.json',
        ),
        launcherOnlyFormat,
      )
      const pending = pendingBuild({ root: folder.install })
      const ready = join(
        pending,
        'ready.json',
      )
      const before = readFileSync(
        ready,
        'utf8',
      )
      const refused = spawnSync(
        process.execPath,
        [
          cli,
          'serve',
          '--json',
        ],
        {
          env: {
            ...env,
            OTHRYS_HOME: incompatibleHome,
          },
          encoding: 'utf8',
        },
      )
      expect(refused.status).toBe(1)
      expect(JSON.parse(refused.stderr)).toMatchObject({ code: 'HOME_FORMAT_NEWER' })
      expect(readdirSync(incompatibleHome)).toEqual(['home-format.json'])
      expect(activeBuildDirectory({ root: folder.install })).toBeUndefined()
      expect(readFileSync(
        ready,
        'utf8',
      )).toBe(before)
      expect(existsSync(join(
        pending,
        'dist/ui/index.html',
      ))).toBe(true)
      expect(info()?.pid).toBe(initial.pid)
      expect(await page()).toContain('Old runtime')

      const secondHome = join(
        root,
        'second-home',
      )
      const lock = new (sqlite().DatabaseSync)(join(
        folder.install,
        'dist/build-activation.sqlite',
      ))
      lock.exec('BEGIN IMMEDIATE')
      const homes = [
        secondHome,
        join(
          root,
          'third-home',
        ),
      ]

      try {
        for (const serveHome of homes) {
          const starter = spawn(
            process.execPath,
            [
              cli,
              'serve',
              '--port',
              '0',
            ],
            {
              env: {
                ...env,
                OTHRYS_HOME: serveHome,
              },
              stdio: 'ignore',
            },
          )
          children.push(starter)
          await until({
            what: 'the installed launcher to claim its home while activation is locked',
            check: () => {
              const claim = join(
                serveHome,
                'server.lock',
              )

              try {
                return JSON.parse(readFileSync(
                  claim,
                  'utf8',
                )).pid === starter.pid
              } catch (error) {
                if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
                  return false
                }

                throw error
              }
            },
          })
        }

        expect(activeBuildDirectory({ root: folder.install })).toBeUndefined()
      } finally {
        lock.close()
      }

      for (const [
        index,
        serveHome,
      ] of homes.entries()) {
        const state = join(
          serveHome,
          'server.json',
        )
        const server = await until({
          what: 'each home to serve from the activated checkout',
          check: async () => {
            try {
              const current = JSON.parse(readFileSync(
                state,
                'utf8',
              )) as {
                pid: number
                port: number
              }
              const url = `http://127.0.0.1:${current.port}`
              const health = await fetch(`${url}/health`)

              const healthPid = health.ok ? (await health.json()).pid : undefined
              const matchingServer = healthPid === children[index + 1].pid

              return matchingServer ? url : undefined
            } catch {
              return undefined
            }
          },
        })
        expect(await fetch(server).then(response => response.text())).toContain('New runtime')
        expect(readFileSync(
          join(
            serveHome,
            'served-runtime',
          ),
          'utf8',
        )).toBe('new')
      }

      expect(info()?.pid).toBe(initial.pid)
      expect(await page()).toContain('Old runtime')
    }

    if (recovery === 'clean' || recovery === 'failed-retry' || recovery === 'two-homes') {
      await execute(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          'const { restartOthrys } = await import(process.argv[1]); await restartOthrys()',
          pathToFileURL(join(
            folder.install,
            'dist/upgrade/restart.js',
          )).href,
        ],
        {
          env,
          timeout: 30_000,
        },
      )
    } else {
      child.kill('SIGKILL')
      await once(
        child,
        'exit',
      )

      if (activeFormat) {
        activatePendingBuild({ root: folder.install })
        writeFileSync(
          join(
            home,
            'home-format.json',
          ),
          JSON.stringify({ version: 3 }),
        )
        const newerHome = join(
          root,
          'unsupported-home',
        )
        mkdirSync(newerHome)
        writeFileSync(
          join(
            newerHome,
            'home-format.json',
          ),
          JSON.stringify({ version: 4 }),
        )
        const refused = spawnSync(
          process.execPath,
          [
            cli,
            'serve',
            '--json',
          ],
          {
            env: {
              ...env,
              OTHRYS_HOME: newerHome,
            },
            encoding: 'utf8',
          },
        )
        expect(refused.status).toBe(1)
        expect(refused.stdout).toBe('')
        expect(JSON.parse(refused.stderr)).toMatchObject({ code: 'HOME_FORMAT_NEWER' })
        expect(readdirSync(newerHome)).toEqual(['home-format.json'])
      } else if (recovery === 'moved-output') {
        const marker = JSON.parse(readFileSync(
          join(
            folder.install,
            '.othrys-upgrade/ready.json',
          ),
          'utf8',
        ))
        renameSync(
          join(
            folder.install,
            '.othrys-upgrade/dist',
          ),
          join(
            folder.install,
            marker.directory,
          ),
        )
      } else {
        writeFileSync(
          join(
            home,
            'server.lock',
          ),
          JSON.stringify({
            pid: process.pid,
            processStart: 'stale identity',
          }),
        )
      }

      const start = () => spawn(
        process.execPath,
        [
          cli,
          'serve',
          '--port',
          '0',
        ],
        {
          cwd: folder.install,
          env,
          stdio: [
            'ignore',
            'ignore',
            'pipe',
          ],
        },
      )
      const starters = recovery === 'simultaneous-start' ? [
        start(),
        start(),
      ] : [start()]
      children.push(...starters)
      const rejected = recovery === 'simultaneous-start' ? Promise.race(starters.map(async starter => {
        let error = ''
        starter.stderr?.on(
          'data',
          chunk => {
            error += String(chunk)
          },
        )
        const [code] = await once(
          starter,
          'close',
        )

        return {
          code,
          error,
        }
      })) : undefined
      await until({
        what: 'the recovered server to answer',
        check: async () => {
          if (recovery === 'legacy-claim') {
            expect(starters[0].exitCode).toBeNull()
          }

          const current = info()

          if (!current || current.pid === initial.pid) {
            return false
          }

          try {
            return (await fetch(`http://127.0.0.1:${current.port}/health`)).ok
          } catch {
            return false
          }
        },
      })

      if (rejected) {
        const loser = await rejected
        expect(loser.code).toBe(1)
        expect(loser.error).toContain('already running')
        expect(starters.map(starter => starter.pid)).toContain(info()?.pid)
      }
    }

    expect(info()?.pid).not.toBe(initial.pid)
    expect(await page()).toContain('New runtime')
    expect(dependencyVersion()).toContain('target dependency')
    expect(execFileSync(
      process.execPath,
      [
        cli,
        '--version',
      ],
      {
        env,
        encoding: 'utf8',
      },
    ).trim()).toBe(`v0.3.1-canary.1+${commit.slice(
      0,
      7,
    )}`)
    expect(JSON.parse(readFileSync(
      join(
        activeBuildDirectory({ root: folder.install })!,
        'version.json',
      ),
      'utf8',
    )).commit).toBe(commit)

    if (recovery === 'retention') {
      processScan.pids = [
        process.pid,
        info()!.pid,
      ]
      onTestFinished(() => {
        processScan.pids = undefined
      })
      const checkout = folder.install
      const serving = activeBuildDirectory({ root: checkout })!
      const pending = pendingBuild({ root: checkout })

      for (const digit of [
        '1',
        '2',
      ]) {
        const nextCommit = digit.repeat(40)
        mkdirSync(
          join(
            pending,
            'dist',
          ),
          { recursive: true },
        )
        writeFileSync(
          join(
            pending,
            'dist/version.json',
          ),
          JSON.stringify({ commit: nextCommit }),
        )
        prepareActivation({
          root: checkout,
          commit: nextCommit,
        })
        activatePendingBuild({ root: checkout })
      }

      await reclaimInactiveBuilds({ root: checkout })
      expect(await page()).toContain('New runtime')
      expect(readFileSync(
        join(
          serving,
          'node_modules/upgrade-runtime-value/index.js',
        ),
        'utf8',
      )).toContain('target dependency')
      const server = children.at(-1)!
      const stopped = once(
        server,
        'exit',
      )
      server.kill('SIGTERM')
      await stopped
      processScan.pids = [process.pid]
      await reclaimInactiveBuilds({ root: checkout })
      expect(existsSync(serving)).toBe(false)
    }
  },
)

test(
  'a fallback build keeps installed runtime dependencies usable',
  async () => {
    const root = join(
      process.env.TMPDIR!,
      'fallback-dependencies',
    )
    mkdirSync(root)
    const folder = upgradeFolder({ root })
    const realPnpm = process.env.OTHRYS_TEST_PNPM

    if (!realPnpm) {
      throw new Error('The dependency test needs pnpm on the original PATH.')
    }

    const { packageManager } = JSON.parse(readFileSync(
      join(
        repository,
        'package.json',
      ),
      'utf8',
    )) as { packageManager: string }
    const env = {
      ...process.env,
      CI: 'true',
    }
    const author = folder.authorCheckout
    mkdirSync(join(
      author,
      'runtime-value',
    ))
    folder.publish({
      files: {
        '.gitignore': 'built.txt\ndist/\nnode_modules/\n',
        'package.json': JSON.stringify({
          name: 'upgrade-runtime-test',
          version: '0.0.1',
          type: 'module',
          packageManager,
          scripts: { build: 'node build.mjs' },
          dependencies: { 'runtime-value': 'file:./runtime-value' },
        }),
        'pnpm-workspace.yaml': 'packages: []\n',
        'runtime-value/package.json': JSON.stringify({
          name: 'runtime-value',
          version: '1.0.0',
          type: 'module',
          exports: './index.js',
        }),
        'runtime-value/index.js': "export const value = 'runtime dependency works'\n",
        'build.mjs': `import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
mkdirSync('dist/cli', { recursive: true })
mkdirSync('dist/ui', { recursive: true })
writeFileSync('dist/cli/othrys.js', "import { value } from 'runtime-value'; console.log(value)\\n")
writeFileSync('dist/ui/index.html', '<h1>Runtime</h1>')
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
writeFileSync('dist/version.json', JSON.stringify({ label: 'v0.0.1-canary.1', commit }))
`,
      },
      message: 'runtime with a local dependency',
    })
    await execute(
      realPnpm,
      [
        'install',
        '--offline',
        '--lockfile-only',
      ],
      {
        cwd: author,
        env,
      },
    )
    const installed = folder.publish({
      files: {
        'pnpm-lock.yaml': readFileSync(
          join(
            author,
            'pnpm-lock.yaml',
          ),
          'utf8',
        ),
      },
      message: 'lock the runtime dependency',
    })
    git({
      cwd: folder.install,
      args: [
        'fetch',
        '-q',
        'origin',
        'main',
      ],
    })
    git({
      cwd: folder.install,
      args: [
        'reset',
        '-q',
        '--hard',
        installed,
      ],
    })
    await execute(
      realPnpm,
      [
        'install',
        '--offline',
        '--frozen-lockfile',
      ],
      {
        cwd: folder.install,
        env,
      },
    )
    await execute(
      realPnpm,
      [
        'run',
        'build',
      ],
      {
        cwd: folder.install,
        env,
      },
    )
    const cli = join(
      folder.install,
      'dist/cli/othrys.js',
    )
    expect(execFileSync(
      process.execPath,
      [cli],
      { encoding: 'utf8' },
    ).trim()).toBe('runtime dependency works')
    folder.publish({
      files: { 'notes.txt': 'a new target commit' },
      message: 'upgrade target',
    })
    const bin = join(
      root,
      'real-pnpm',
    )
    mkdirSync(bin)
    writeFileSync(
      join(
        bin,
        'pnpm',
      ),
      `#!/bin/sh\nexec '${realPnpm.replaceAll(
        "'",
        "'\\''",
      )}' "$@"\n`,
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}:${process.env.PATH}`
    process.env.OTHRYS_GH_AXI = join(
      root,
      'unavailable-gh-axi',
    )
    process.env.OTHRYS_GH = process.env.OTHRYS_GH_AXI
    const result = await runUpgrade({
      root: folder.install,
      channel: 'canary',
    })
    expect(result.state).toBe('upgraded')
    expect(execFileSync(
      process.execPath,
      [cli],
      { encoding: 'utf8' },
    ).trim()).toBe('runtime dependency works')
    activatePendingBuild({ root: folder.install })
    const activated = activeBuildDirectory({ root: folder.install })

    if (!activated) {
      throw new Error('The fallback build did not activate.')
    }

    expect(execFileSync(
      process.execPath,
      [
        join(
          activated,
          'cli/othrys.js',
        ),
      ],
      { encoding: 'utf8' },
    ).trim()).toBe('runtime dependency works')
  },
)

test(
  'returning to a compatible release from before prebuilt upgrades restores the checkout runtime',
  async () => {
    const root = join(
      process.env.TMPDIR!,
      'legacy-stable-return',
    )
    mkdirSync(root)
    upgradeFolder({ root })
    const pnpm = process.env.OTHRYS_TEST_PNPM

    if (!pnpm) {
      throw new Error('The stable return test needs pnpm on the original PATH.')
    }

    const originalPath = process.env.PATH
    const bin = join(
      root,
      'real-pnpm',
    )
    mkdirSync(bin)
    writeFileSync(
      join(
        bin,
        'pnpm',
      ),
      `#!/bin/sh\nexec '${pnpm.replaceAll(
        "'",
        "'\\''",
      )}' "$@"\n`,
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}:${originalPath}`
    const home = join(
      root,
      'home',
    )
    const originalHome = process.env.OTHRYS_HOME
    process.env.OTHRYS_HOME = home
    const info = join(
      home,
      'server.json',
    )
    const serverInfo = () => existsSync(info) ? JSON.parse(readFileSync(
      info,
      'utf8',
    )) as {
      pid: number
      port: number
    } : undefined
    onTestFinished(() => {
      process.env.PATH = originalPath
      process.env.OTHRYS_HOME = originalHome
    })
    const current = git({
      cwd: repository,
      args: [
        'rev-parse',
        'HEAD',
      ],
    })
    const stable = git({
      cwd: repository,
      args: [
        'log',
        '--format=%H',
        '--diff-filter=A',
        'HEAD',
        '--',
        'server/store/home-format.json',
      ],
    }).split('\n')
      .at(-1)!
    const origin = join(
      root,
      'stable-origin.git',
    )
    git({
      cwd: root,
      args: [
        'clone',
        '--bare',
        '--shared',
        repository,
        origin,
      ],
    })
    git({
      cwd: origin,
      args: [
        'update-ref',
        'refs/heads/main',
        current,
      ],
    })
    expect(git({
      cwd: origin,
      args: [
        'ls-tree',
        stable,
        '--',
        'server/upgrade/artifacts.ts',
      ],
    })).toBe('')
    git({
      cwd: origin,
      args: [
        'tag',
        'v999.0.0',
        stable,
      ],
    })
    const checkout = join(
      root,
      'checkout',
    )
    git({
      cwd: root,
      args: [
        'clone',
        '--branch',
        'main',
        origin,
        checkout,
      ],
    })
    const env = {
      ...process.env,
      CI: 'true',
    }
    await execute(
      pnpm,
      [
        'install',
        '--frozen-lockfile',
      ],
      {
        cwd: checkout,
        env,
      },
    )
    const generated = join(
      repository,
      'dist',
    )
    cpSync(
      generated,
      join(
        checkout,
        'dist',
      ),
      { recursive: true },
    )
    const pending = pendingBuild({ root: checkout })

    const stage = () => {
      const output = join(
        pending,
        'dist',
      )
      mkdirSync(
        pending,
        { recursive: true },
      )
      cpSync(
        generated,
        output,
        { recursive: true },
      )
      writeFileSync(
        join(
          output,
          'ui/index.html',
        ),
        '<h1>Canary runtime</h1>',
      )
      prepareActivation({
        root: checkout,
        commit: current,
      })
    }

    stage()
    activatePendingBuild({ root: checkout })
    const cli = join(
      checkout,
      'dist/cli/othrys.js',
    )
    const child = spawn(
      process.execPath,
      [
        cli,
        'serve',
        '--port',
        '0',
      ],
      {
        env,
        stdio: 'ignore',
      },
    )
    onTestFinished(async () => {
      const server = serverInfo()

      if (!server) {
        child.kill('SIGTERM')

        return
      }

      process.kill(
        server.pid,
        'SIGTERM',
      )
      await until({
        what: 'the stable return server to stop',
        check: () => !existsSync(info),
      })
    })
    const initial = await until({
      what: 'the installed canary to answer',
      check: async () => {
        const server = serverInfo()

        try {
          return server && (await fetch(`http://127.0.0.1:${server.port}/health`)).ok ? server : undefined
        } catch {
          return undefined
        }
      },
    })
    expect(await fetch(`http://127.0.0.1:${initial.port}/`).then(response => response.text())).toContain('Canary runtime')
    stage()
    const returningReleaseFormat = 1
    writeFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'home-format.json',
      ),
      JSON.stringify({ version: returningReleaseFormat }),
    )

    const result = await runUpgrade({
      root: checkout,
      channel: 'stable',
    })
    expect(result).toMatchObject({
      state: 'upgraded',
      to: stable,
      reasons: expect.arrayContaining([expect.stringContaining('building in the checkout')]),
    })
    expect(existsSync(pending)).toBe(false)
    expect(activeBuildDirectory({ root: checkout })).toBeUndefined()
    const restart = pathToFileURL(join(
      checkout,
      'dist/upgrade/restart.js',
    )).href
    await execute(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        'const { restartOthrys } = await import(process.argv[1]); await restartOthrys()',
        restart,
      ],
      { env },
    )
    const running = serverInfo()!
    expect(running.pid).not.toBe(initial.pid)
    const url = `http://127.0.0.1:${running.port}`
    const health = await fetch(`${url}/health`)
    expect(health.ok).toBe(true)
    expect(await health.json()).toMatchObject({ pid: running.pid })
    const stableUi = readFileSync(
      join(
        checkout,
        'dist/ui/index.html',
      ),
      'utf8',
    )
    const script = /src="([^"]+\.js)"/.exec(stableUi)![1]
    expect(await fetch(url).then(response => response.text())).toContain(script)
    expect((await fetch(new URL(
      script,
      url,
    ))).ok).toBe(true)
    const version = JSON.parse(readFileSync(
      join(
        checkout,
        'dist/version.json',
      ),
      'utf8',
    )) as { commit: string }
    expect(version.commit).toBeTruthy()
    expect(stable.startsWith(version.commit)).toBe(true)
    const { stdout: upgradeRoot } = await execute(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        'const { OTHRYS_ROOT } = await import(process.argv[1]); console.log(OTHRYS_ROOT)',
        pathToFileURL(join(
          checkout,
          'dist/upgrade/runner.js',
        )).href,
      ],
      { env },
    )
    expect(upgradeRoot.trim()).toBe(git({
      cwd: checkout,
      args: [
        'rev-parse',
        '--show-toplevel',
      ],
    }))
  },
  180_000,
)
