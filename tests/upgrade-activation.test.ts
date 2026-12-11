import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect, onTestFinished, test } from 'vitest'
import { runUpgrade } from '#upgrade/runner.ts'
import { until } from './setup/until.ts'
import { git, upgradeFolder } from './setup/upgrade.ts'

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
    const folder = upgradeFolder({ root })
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
    symlinkSync(
      join(
        repository,
        'node_modules',
      ),
      join(
        folder.install,
        'node_modules',
      ),
    )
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
    const commit = folder.publish({
      files: { 'build.sh': `rm -rf dist\ncp -R '${payload}/dist' dist\n` },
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
    process.env.OTHRYS_GH_AXI = join(
      import.meta.dirname,
      'setup/fixtures/upgrade-gh-axi.mjs',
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
    const result = await runUpgrade({
      root: folder.install,
      channel: 'canary',
    })
    expect(result).toMatchObject({
      state: 'upgraded',
      to: commit,
    })
    expect(info()?.pid).toBe(initial.pid)
    expect(await page()).toContain('Old runtime')

    if (recovery === 'clean') {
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

      if (recovery === 'moved-output') {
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

      children.push(spawn(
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
      ))
      await until({
        what: 'the recovered server to answer',
        check: async () => {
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
    }

    expect(info()?.pid).not.toBe(initial.pid)
    expect(await page()).toContain('New runtime')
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
    ).trim()).toBe(`v0.3.1-canary.1+${commit}`)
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
  },
)
