import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

const [
  program,
  folder,
  commit,
  version,
  receipt,
] = process.argv.slice(2)
assert(process.env.GITHUB_ACTIONS === 'true' && program && folder && commit && /^[0-9a-f]{40}$/.test(commit) && version && receipt)
const home = await mkdtemp(join(
  tmpdir(),
  'othrys-packed-proof-',
))
const executable = await realpath(program)
const server = await realpath(folder)
const built = JSON.parse(await readFile(
  join(
    server,
    'dist/version.json',
  ),
  'utf8',
))
assert.equal(
  built.label,
  `v${version}`,
)
assert.equal(
  built.commit,
  commit,
)
const child = spawn(
  executable,
  [
    join(
      server,
      'dist/cli/othrys.js',
    ),
    'serve',
    '--port',
    '0',
  ],
  {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      OTHRYS_HOME: home,
    },
    stdio: [
      'ignore',
      'inherit',
      'inherit',
    ],
  },
)
const ended = once(
  child,
  'exit',
)

try {
  const deadline = Date.now() + 60_000
  let health: unknown
  let base = ''
  let lastError: unknown

  while (Date.now() < deadline) {
    assert(
      child.exitCode === null && child.signalCode === null,
      'Packed server exited before answering',
    )

    try {
      const saved = JSON.parse(await readFile(
        join(
          home,
          'server.json',
        ),
        'utf8',
      ))
      base = `http://127.0.0.1:${saved.port}`
      const response = await fetch(
        `${base}/health`,
        { signal: AbortSignal.timeout(2000) },
      )
      assert(response.ok)
      health = await response.json()
      break
    } catch (error) {
      lastError = error
      await pause(500)
    }
  }

  assert(
    health,
    `Packed server did not answer: ${lastError}`,
  )
  const page = await fetch(
    base,
    { signal: AbortSignal.timeout(2000) },
  )
  assert(page.ok)
  assert.match(
    await page.text(),
    /Othrys/,
  )
  await writeFile(
    receipt,
    JSON.stringify(
      {
        result: 'passed',
        executable,
        server,
        built,
        health,
        pageAnswered: true,
        platform: process.platform,
        architecture: process.arch,
      },
      null,
      2,
    ) + '\n',
  )
} finally {
  const force = setTimeout(
    () => child.kill('SIGKILL'),
    20_000,
  )
  child.kill('SIGTERM')
  await ended
  clearTimeout(force)
  await rm(
    home,
    {
      recursive: true,
      force: true,
    },
  )
}
