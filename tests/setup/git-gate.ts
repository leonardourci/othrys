import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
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
  const script = join(
    bin,
    'gate.cjs',
  )
  writeFileSync(
    script,
    `
const { once } = require('node:events')
const { connect } = require('node:net')

async function waitForRelease() {
  const socket = connect(Number(process.env.OTHRYS_TEST_GIT_PORT), '127.0.0.1')
  socket.setTimeout(${WAIT_MS}, () => socket.destroy(new Error('checkout gate was never released')))
  socket.resume()
  await once(socket, 'end')
}

waitForRelease().catch(error => {
  console.error(error)
  process.exitCode = 1
})
`,
  )
  writeFileSync(
    join(
      bin,
      'git',
    ),
    `#!/bin/sh
if [ "$1" = '-C' ] && [ "$2" = "$OTHRYS_TEST_GATED_COPY" ] && [ "$3" = 'status' ] && [ ! -d "$OTHRYS_TEST_GIT_CLAIM" ]; then
  for arg in "$@"; do
    if [ "$arg" = '--untracked-files=normal' ]; then
      if mkdir "$OTHRYS_TEST_GIT_CLAIM" 2>/dev/null; then
        node "$OTHRYS_TEST_GIT_GATE" || exit "$?"
      elif [ ! -d "$OTHRYS_TEST_GIT_CLAIM" ]; then
        printf 'Cannot claim Git gate: %s\n' "$OTHRYS_TEST_GIT_CLAIM" >&2
        exit 1
      fi
      break
    fi
  done
fi
exec "$OTHRYS_TEST_GIT" "$@"
`,
    { mode: 0o755 },
  )
  const server = createServer()
  server.listen(
    0,
    '127.0.0.1',
  )
  await once(
    server,
    'listening',
  )
  const address = server.address()

  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Git gate did not bind a TCP port')
  }

  let releaseRequested = false
  let connection: Socket | undefined

  const release = () => {
    if (releaseRequested) {
      return
    }

    releaseRequested = true
    connection?.end()
  }

  server.once(
    'connection',
    (socket: Socket) => {
      connection = socket

      if (releaseRequested) {
        socket.end()
      }
    },
  )
  const entered = once(
    server,
    'connection',
    { signal: AbortSignal.timeout(WAIT_MS) },
  )
  Object.assign(
    process.env,
    {
      PATH: `${bin}:${environment.PATH}`,
      OTHRYS_TEST_GIT: executable,
      OTHRYS_TEST_GATED_COPY: cwd,
      OTHRYS_TEST_GIT_GATE: script,
      OTHRYS_TEST_GIT_PORT: String(address.port),
      OTHRYS_TEST_GIT_CLAIM: join(
        bin,
        'claim',
      ),
    },
  )

  return {
    entered,
    release,
    close: async () => {
      release()
      const closed = once(
        server,
        'close',
      )
      server.close()

      try {
        await closed
      } finally {
        process.env = environment
      }
    },
  }
}
