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
let baseline: Promise<string> | undefined

function baselineCli(): Promise<string> {
  baseline ??= (async () => {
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
      'hypnos-baseline',
    )
    mkdirSync(
      folder,
      { recursive: true },
    )
    const archive = join(
      process.env.TMPDIR!,
      'hypnos-baseline.tar',
    )
    await exec(
      'git',
      [
        'archive',
        '--output',
        archive,
        BASELINE,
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

    try {
      await exec(
        pnpm,
        [
          'install',
          '--frozen-lockfile',
          '--ignore-scripts',
          '--offline',
        ],
        {
          cwd: folder,
          timeout: BASELINE_TIMEOUT_MS,
          env,
        },
      )
    } catch (error) {
      const failed = error as Error & {
        stdout?: string
        stderr?: string
        code?: string
        signal?: string
        killed?: boolean
      }
      console.log(
        'BASELINE_INSTALL_FAILURE',
        JSON.stringify({
          message: failed.message,
          stdout: failed.stdout,
          stderr: failed.stderr,
          code: failed.code,
          signal: failed.signal,
          killed: failed.killed,
          pnpm,
          store: modules.storeDir,
        }),
      )
      throw error
    }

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

  return baseline
}

export async function runBaselineServer({ titanId }: { titanId: string }): Promise<void> {
  const cli = await baselineCli()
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
    await exec(
      process.execPath,
      [
        cli,
        'task',
        'create',
        '--key',
        'baseline-night',
        '--title',
        'Created by the baseline server',
        '--no-start',
        '--titan',
        titanId,
        '--json',
      ],
      {
        env,
        timeout: WAIT_MS,
      },
    )
    const settings = JSON.parse(readFileSync(
      join(
        home,
        'settings.json',
      ),
      'utf8',
    ))

    if (!settings.titans[titanId]) {
      throw new Error('The baseline server lost the existing Titan')
    }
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
