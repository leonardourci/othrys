import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { join } from 'node:path'
import { WAIT_MS } from './until.ts'

export async function pauseGit({
  cwd,
  bin,
}: {
  cwd: string
  bin: string
}) {
  const environment = { ...process.env }
  const executable = execFileSync(
    'sh',
    [
      '-c',
      'command -v git',
    ],
    { encoding: 'utf8' },
  ).trim()
  const server = createServer()
  server.listen(
    0,
    '127.0.0.1',
  )
  await once(
    server,
    'listening',
  )
  const { port } = server.address() as AddressInfo
  let connection: Socket | undefined
  const entered = once(
    server,
    'connection',
    { signal: AbortSignal.timeout(WAIT_MS) },
  ).then(([socket]) => {
    connection = socket as Socket
  })
  const script = join(
    bin,
    'gate.cjs',
  )
  writeFileSync(
    script,
    `
const { spawnSync } = require('node:child_process')
const { once } = require('node:events')
const { writeFileSync } = require('node:fs')
const { connect } = require('node:net')
;(async () => {
  writeFileSync(process.env.OTHRYS_TEST_GIT_ENTERED, '')
  const socket = connect(${port}, '127.0.0.1')
  socket.setTimeout(${WAIT_MS}, () => socket.destroy(new Error('checkout gate was never released')))
  socket.resume()
  await once(socket, 'end')
  const result = spawnSync(process.env.OTHRYS_TEST_GIT, process.argv.slice(2))
  process.stdout.write(result.stdout ?? '')
  process.stderr.write(result.stderr ?? '')
  process.exitCode = result.status ?? 1
})().catch(error => { console.error(error); process.exitCode = 1 })
`,
  )
  writeFileSync(
    join(
      bin,
      'git',
    ),
    `#!/bin/sh
if [ "$1" = '-C' ] && [ "$2" = "$OTHRYS_TEST_GATED_COPY" ] && [ "$3" = 'status' ] && [ ! -e "$OTHRYS_TEST_GIT_ENTERED" ]; then
  for arg in "$@"; do
    if [ "$arg" = '--untracked-files=normal' ]; then
      exec node "$OTHRYS_TEST_GIT_GATE" "$@"
    fi
  done
fi
exec "$OTHRYS_TEST_GIT" "$@"
`,
    { mode: 0o755 },
  )
  Object.assign(
    process.env,
    {
      PATH: `${bin}:${environment.PATH}`,
      OTHRYS_TEST_GIT: executable,
      OTHRYS_TEST_GATED_COPY: cwd,
      OTHRYS_TEST_GIT_GATE: script,
      OTHRYS_TEST_GIT_ENTERED: join(
        bin,
        'entered',
      ),
    },
  )

  return {
    entered,
    release: () => connection?.end(),
    close: async () => {
      connection?.end()
      const closed = once(
        server,
        'close',
      )
      server.close()
      await closed
      process.env = environment
    },
  }
}
