import { execFile, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse } from 'yaml'
import { promisify } from 'node:util'
import { othrysHome } from '#store/paths.ts'
import { until, WAIT_MS } from './until.ts'

const exec = promisify(execFile)
const BASELINE = 'b408c9f20'
const BASELINE_TIMEOUT_MS = 45_000
const baselines = new Map<string, Promise<string>>()

export function buildBaselineServer({
  commit = BASELINE,
}: {
  commit?: string
} = {}): Promise<string> {
  const known = baselines.get(commit)

  if (known) {
    return known
  }

  const built = (async () => {
    const root = join(
      import.meta.dirname,
      '..',
      '..',
    )
    const pnpm = process.env.OTHRYS_TEST_PNPM

    if (!pnpm) {
      throw new Error('The baseline build needs the original pnpm executable')
    }

    const modules = parse(readFileSync(
      join(
        root,
        'node_modules',
        '.modules.yaml',
      ),
      'utf8',
    )) as { storeDir: string }
    const env = {
      ...process.env,
      CI: 'true',
      pnpm_config_store_dir: modules.storeDir,
      PATH: `${dirname(pnpm)}:${process.env.PATH}`,
    }
    const folder = join(
      process.env.TMPDIR!,
      `baseline-${commit}`,
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    const archive = `${folder}.tar`
    await exec(
      'git',
      [
        'archive',
        '--output',
        archive,
        commit,
      ],
      {
        cwd: root,
        timeout: WAIT_MS,
      },
    )
    await exec(
      'tar',
      [
        '-xf',
        archive,
        '-C',
        folder,
      ],
      { timeout: WAIT_MS },
    )
    await exec(
      pnpm,
      [
        'install',
        '--frozen-lockfile',
        '--ignore-scripts',
      ],
      {
        cwd: folder,
        timeout: BASELINE_TIMEOUT_MS,
        env,
      },
    )
    const hook = join(
      root,
      'apps',
      'hook',
      'built',
    )

    if (existsSync(hook)) {
      cpSync(
        hook,
        join(
          folder,
          'apps',
          'hook',
          'built',
        ),
        { recursive: true },
      )
    }

    await exec(
      pnpm,
      [
        'run',
        'build',
      ],
      {
        cwd: folder,
        timeout: BASELINE_TIMEOUT_MS,
        env,
        maxBuffer: 8 * 1024 * 1024,
      },
    )

    return join(
      folder,
      'dist',
      'cli',
      'othrys.js',
    )
  })()
  baselines.set(
    commit,
    built,
  )

  return built
}

// The older server holds the home while `work` runs, then stops.
export async function withBaselineServer({
  cli,
  work,
}: {
  cli: string
  work({
    run,
    port,
  }: {
    run({ args }: { args: string[] }): Promise<unknown>
    port: number
  }): Promise<void>
}): Promise<void> {
  const home = othrysHome()
  const env = {
    ...process.env,
    OTHRYS_HOME: home,
  }
  const child = spawn(
    process.execPath,
    [
      cli,
      'serve',
      '--port',
      '0',
      '--json',
    ],
    { env },
  )
  child.stdin.end()
  let stdout = ''
  let stderr = ''
  child.stdout.on(
    'data',
    data => stdout += String(data),
  )
  child.stderr.on(
    'data',
    data => stderr += String(data),
  )
  let exited = false
  const stopped = new Promise<void>((
    resolve,
    reject,
  ) => {
    child.once(
      'error',
      reject,
    )
    child.once(
      'exit',
      () => {
        exited = true
        resolve()
      },
    )
  })

  try {
    await until({
      what: 'the baseline server to listen beside the saved night',
      check: () => {
        if (exited) {
          throw new Error(`Baseline server exited: ${stdout}\n${stderr}`)
        }

        return stdout.split('\n').some(line => {
          try {
            return JSON.parse(line).server === 'running'
          } catch {
            return false
          }
        })
      },
    })
    const running = stdout.split('\n').find(line => line.includes('"running"'))!
    const { url } = JSON.parse(running) as { url: string }
    await work({
      port: Number(new URL(url).port),
      run: ({ args }) => exec(
        process.execPath,
        [
          cli,
          ...args,
          '--json',
        ],
        {
          env,
          timeout: WAIT_MS,
        },
      ),
    })
  } finally {
    child.kill('SIGTERM')

    try {
      await until({
        what: 'the baseline server to stop',
        check: () => exited,
      })
    } finally {
      if (!exited) {
        child.kill('SIGKILL')
      }

      await stopped
    }
  }
}

export async function runBaselineServer({
  cli,
  titanId,
}: {
  cli: string
  titanId: string
}): Promise<void> {
  await withBaselineServer({
    cli,
    work: async ({ run }) => {
      await run({
        args: [
          'task',
          'create',
          '--key',
          'baseline-night',
          '--title',
          'Created by the baseline server',
          '--no-start',
          '--titan',
          titanId,
        ],
      })
      const settings = JSON.parse(readFileSync(
        join(
          othrysHome(),
          'settings.json',
        ),
        'utf8',
      ))

      if (!settings.titans[titanId]) {
        throw new Error('The baseline server lost the existing Titan')
      }
    },
  })
}
