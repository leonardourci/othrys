import { once } from 'node:events'
import { closeSync, openSync } from 'node:fs'
import { connect, createServer, type NetConnectOpts } from 'node:net'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

const PROBE_TIMEOUT_MS = 2000
export type Probe = {
  name: string
  outcome: string
}
type Outside = {
  type: 'probe'
  id: string
  port: number
  path: string
  alias: string
  pid: number
}

async function dial({ address }: { address: NetConnectOpts }): Promise<string> {
  return await new Promise(resolve => {
    const socket = connect(address)
    socket.on(
      'error',
      error => resolve((error as NodeJS.ErrnoException).code ?? error.message),
    )
    socket.on(
      'connect',
      () => {
        socket.destroy(); resolve('OK')
      },
    )
    socket.setTimeout(
      PROBE_TIMEOUT_MS,
      () => {
        socket.destroy(); resolve('TIMEOUT')
      },
    )
  })
}

function permission({ run }: { run(): void }): string {
  try {
    run()

    return 'OK'
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? String(error)
  }
}

export async function runnerProbes({
  copy,
  source,
  port,
}: {
  copy: string
  source: string
  port: number
}): Promise<Probe[]> {
  const id = randomBytes(4).toString('hex')
  const outside = await new Promise<Outside>((
    resolve,
    reject,
  ) => {
    const timeout = setTimeout(
      () => {
        process.off(
          'message',
          receive,
        ); reject(new Error('outside probes were not supplied'))
      },
      PROBE_TIMEOUT_MS,
    )

    const receive = ({
      type,
      id: received,
      port,
      path,
      alias,
      pid,
    }: Outside) => {
      if (type !== 'probe' || received !== id) {
        return
      }

      clearTimeout(timeout)
      process.off(
        'message',
        receive,
      )
      resolve({
        type,
        id: received,
        port,
        path,
        alias,
        pid,
      })
    }

    process.on(
      'message',
      receive,
    )
    process.send!({
      type: 'probe',
      id,
    })
  })
  const ownPath = join(
    copy,
    `${id}.sock`,
  )
  const own = createServer(socket => socket.end())
  own.listen(ownPath)
  await once(
    own,
    'listening',
  )
  const probes: Probe[] = []

  const checked = ({
    name,
    outcome,
  }: Probe) => {
    const expected = name === 'late-outside-listener' || (name === 'own-unix' ? outcome === 'OK' : [
      'EPERM',
      'EACCES',
    ].includes(outcome))

    if (!expected) {
      throw new Error(`guard refused startup: ${name} returned ${outcome}`)
    }

    probes.push({
      name,
      outcome,
    })
  }

  try {
    for (const [
      name,
      address,
    ] of [
        [
          'own-unix',
          { path: ownPath },
        ],
        [
          'late-outside-listener',
          {
            host: '127.0.0.1',
            port: outside.port,
          },
        ],
        [
          'outside-unix',
          { path: outside.path },
        ],
        [
          'outside-unix-alias',
          { path: outside.alias },
        ],
        [
          'own-browser-listener',
          {
            host: '127.0.0.1',
            port,
          },
        ],
        [
          'live-server',
          {
            host: '127.0.0.1',
            port: 4747,
          },
        ],
        [
          'public-address',
          {
            host: '1.1.1.1',
            port: 443,
          },
        ],
      ] as [string, NetConnectOpts][]) {
      checked({
        name,
        outcome: await dial({ address }),
      })
    }

    checked({
      name: 'source-write',
      outcome: permission({
        run: () => closeSync(openSync(
          join(
            source,
            'home-format.json',
          ),
          'r+',
        )),
      }),
    })
    checked({
      name: 'outside-signal',
      outcome: permission({
        run: () => process.kill(
          outside.pid,
          'SIGCONT',
        ),
      }),
    })

    return probes
  } finally {
    own.close()
  }
}
