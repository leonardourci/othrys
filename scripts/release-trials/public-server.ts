import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

const root = process.env.RUNNER_TEMP
const [mode] = process.argv.slice(2)

if (process.env.GITHUB_ACTIONS !== 'true' || !root || ![
  'fresh',
  'upgrade',
].includes(mode ?? '')) {
  throw new Error('Usage: public-server.ts <fresh|upgrade> on a disposable GitHub runner')
}

const home = join(
  homedir(),
  '.othrys',
)
assert(
  !existsSync(home),
  'A clean runner must have no Othrys home',
)
const source = join(
  homedir(),
  '.local/share/othrys/source',
)
const report: Record<string, unknown> = {
  mode,
  platform: process.platform,
  cleanHome: true,
}
const log = join(
  root,
  `public-${mode}.log`,
)

const run = ({
  command,
  args,
  cwd = root,
}: {
  command: string
  args: string[]
  cwd?: string
}) => {
  try {
    const text = execFileSync(
      command,
      args,
      {
        cwd,
        encoding: 'utf8',
        timeout: 360_000,
        stdio: [
          'ignore',
          'pipe',
          'pipe',
        ],
      },
    )
    appendFileSync(
      log,
      text,
    )

    return text
  } catch (error) {
    if (error && typeof error === 'object' && 'stderr' in error) {
      appendFileSync(
        log,
        String(error.stderr),
      )
    }

    throw error
  }
}

const cli = ({ args }: { args: string[] }) => run({
  command: process.execPath,
  args: [
    join(
      source,
      'dist/cli/othrys.js',
    ),
    ...args,
    '--actor',
    'cli',
  ],
  cwd: source,
})

const health = async () => {
  const server = JSON.parse(readFileSync(
    join(
      home,
      'server.json',
    ),
    'utf8',
  ))
  const base = `http://127.0.0.1:${server.port}`
  const response = await fetch(
    `${base}/health`,
    { signal: AbortSignal.timeout(3000) },
  )
  assert(response.ok)

  return {
    base,
    value: await response.json() as {
      version: string
      pid: number
    },
  }
}

const waitFor = async ({ version }: { version: string }) => {
  const deadline = Date.now() + 300_000
  let lastError: unknown

  while (Date.now() < deadline) {
    try {
      const current = await health()

      if (current.value.version.startsWith(version)) {
        return current
      }
    } catch (error) {
      lastError = error
    }

    await pause(500)
  }

  throw new Error(`The real installed server did not answer with ${version}: ${String(lastError)}`)
}

let child: ReturnType<typeof spawn> | undefined
let active: Awaited<ReturnType<typeof health>> | undefined
let failure: unknown

try {
  if (mode === 'fresh') {
    run({
      command: '/bin/sh',
      args: [
        '-c',
        'curl -fsSL https://github.com/leonardourci/othrys/releases/latest/download/install.sh | sh',
      ],
    })
    report.installer = 'curl -fsSL https://github.com/leonardourci/othrys/releases/latest/download/install.sh | sh'
  } else {
    mkdirSync(
      source,
      { recursive: true },
    )
    run({
      command: 'git',
      args: [
        'clone',
        '--quiet',
        '--single-branch',
        '--branch',
        'v0.6.1',
        'https://github.com/leonardourci/othrys.git',
        source,
      ],
    })
    run({
      command: 'curl',
      args: [
        '-fsSL',
        '--max-time',
        '120',
        '-o',
        join(
          root,
          'old-server.tar.gz',
        ),
        'https://github.com/leonardourci/othrys/releases/download/v0.6.1/othrys-server-v0.6.1.tar.gz',
      ],
    })
    run({
      command: 'tar',
      args: [
        '-xzf',
        join(
          root,
          'old-server.tar.gz',
        ),
        '-C',
        source,
      ],
    })
    run({
      command: 'npx',
      args: [
        '--yes',
        'pnpm@11',
        'install',
        '--frozen-lockfile',
        '--prod',
        '--ignore-scripts',
      ],
      cwd: source,
    })
    mkdirSync(home)
    writeFileSync(
      join(
        home,
        'settings.json',
      ),
      JSON.stringify({
        global: {
          upgradeChannel: 'stable',
          fontSize: 17,
        },
      }),
    )
    mkdirSync(join(
      home,
      'memory',
    ))
    writeFileSync(
      join(
        home,
        'memory/owner.md',
      ),
      '# Owner\n\nKeep the synthetic garden plan.\n',
    )
    const stream = createWriteStream(
      log,
      { flags: 'a' },
    )
    child = spawn(
      process.execPath,
      [
        join(
          source,
          'dist/cli/othrys.js',
        ),
        'serve',
        '--port',
        '0',
      ],
      {
        cwd: source,
        stdio: [
          'ignore',
          'pipe',
          'pipe',
        ],
      },
    )
    child.stdout!.pipe(stream)
    child.stderr!.pipe(stream)
    active = await waitFor({ version: 'v0.6.1' })
    report.before = active.value
    report.upgradeReceipt = cli({
      args: [
        'titan',
        'upgrade',
        '--titan',
        'default',
        '--event-id',
        'public-stable-062',
      ],
    })
  }

  active = await waitFor({ version: 'v0.6.2' })
  assert(active.value.version.includes('9d91b94'))
  report.after = active.value
  const response = await fetch(
    active.base,
    { signal: AbortSignal.timeout(10_000) },
  )
  assert.equal(
    response.status,
    200,
  )
  assert.match(
    await response.text(),
    /<html|<!doctype html/i,
  )
  report.pageAnswers = true
  assert.equal(
    run({
      command: 'git',
      args: [
        'rev-parse',
        'HEAD',
      ],
      cwd: source,
    }).trim(),
    '9d91b9405bbbe5133482296ed0d12e3c7a8be759',
  )

  if (mode === 'upgrade') {
    assert.equal(
      readFileSync(
        join(
          home,
          'memory/owner.md',
        ),
        'utf8',
      ),
      '# Owner\n\nKeep the synthetic garden plan.\n',
    )
    assert.equal(
      JSON.parse(readFileSync(
        join(
          home,
          'settings.json',
        ),
        'utf8',
      )).global.fontSize,
      17,
    )
    report.syntheticMemoryAndSettingsPreserved = true
  }

  report.result = 'passed'
} catch (error) {
  report.result = 'failed'
  report.error = error instanceof Error ? error.message : String(error)
  failure = error
}

let cleanupFailure: unknown

try {
  if (mode === 'fresh' && existsSync(join(
    source,
    'dist/cli/othrys.js',
  ))) {
    report.removeService = cli({
      args: [
        'setup',
        '--remove',
      ],
    })
  } else {
    if (active?.value.pid) {
      try {
        process.kill(
          active.value.pid,
          'SIGTERM',
        )
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
          throw error
        }
      }
    }

    if (child && child.exitCode === null) {
      child.kill('SIGTERM')
    }
  }
} catch (error) {
  cleanupFailure = error
  report.cleanupError = error instanceof Error ? error.message : String(error)
  report.result = 'failed'
}

writeFileSync(
  join(
    root,
    `public-${mode}.json`,
  ),
  JSON.stringify(
    report,
    null,
    2,
  ) + '\n',
)

if (failure) {
  throw failure
}

if (cleanupFailure) {
  throw cleanupFailure
}

console.log(`Verified public ${mode} on ${process.platform}: 0.6.2 at 9d91b94 answers with its page.`)
