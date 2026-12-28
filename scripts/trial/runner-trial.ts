import { fork } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Server } from 'node:net'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { macBox, keptFormat, lock, GUARD_FOLDER } from './guarded-serve.ts'

export const TRIAL_TIMEOUT_MS = 30_000
export const CONTROL_SOCKET = 'control.sock'
const TRIAL_STATE = 'runner-trial.json'
const MAX_SOCKET_PATH_BYTES = 100

const probeListener = () => createServer(socket => {
  socket.on(
    'error',
    () => socket.destroy(),
  )
  socket.end()
})

function trialCopy({ copy: folder }: { copy: string }): string {
  const copy = realpathSync(folder)

  if (!existsSync(keptFormat({ copy }))) {
    throw new Error(`${copy} is not a copy made by trial-guarded-copy`)
  }

  return copy
}

export const trialState = ({ copy }: { copy: string }) => join(
  copy,
  GUARD_FOLDER,
  TRIAL_STATE,
)

export async function controlRunnerTrial({
  copy: folder,
  action,
  build,
}: {
  copy: string
  action: 'restart' | 'stop'
  build?: string
}): Promise<void> {
  const copy = trialCopy({ copy: folder })

  if (!existsSync(trialState({ copy }))) {
    if (action === 'stop') {
      return
    }

    throw new Error(`${copy} has no runner trial to restart`)
  }

  const state = JSON.parse(readFileSync(
    trialState({ copy }),
    'utf8',
  )) as {
    token: string
    error?: string
  }

  if (state.error) {
    throw new Error(state.error)
  }

  if (action === 'restart' && !build) {
    throw new Error('--restart requires --build <build folder>')
  }

  const socket = connect(join(
    copy,
    CONTROL_SOCKET,
  ))
  socket.setTimeout(
    TRIAL_TIMEOUT_MS,
    () => socket.destroy(new Error('trial control timed out')),
  )
  const reply = new Promise<void>((
    resolve,
    reject,
  ) => {
    let received = ''
    socket.on(
      'error',
      reject,
    )
    socket.on(
      'data',
      chunk => {
        received += String(chunk)

        if (!received.includes('\n')) {
          return
        }

        const response = JSON.parse(received.split('\n')[0]!) as { error?: string }
        socket.end()

        if (response.error) {
          reject(new Error(response.error))
        } else {
          resolve()
        }
      },
    )
    socket.on(
      'end',
      () => {
        if (!received.includes('\n')) {
          reject(new Error('trial closed without a receipt'))
        }
      },
    )
  })
  socket.on(
    'connect',
    () => socket.write(`${JSON.stringify({
      action,
      token: state.token,
      build: build && realpathSync(build),
    })}\n`),
  )

  try {
    await reply
  } finally {
    socket.destroy()
  }
}

export async function serveRunnerTrial({
  copy: folder,
  build,
  box = macBox,
}: {
  copy: string
  build: string
  box?({
    copy,
    runners,
  }: {
    copy: string
    runners: boolean
  }): string[]
}): Promise<number> {
  const copy = trialCopy({ copy: folder })
  const sandboxCommand = box({
    copy,
    runners: true,
  })
  const selectedBuild = realpathSync(build)

  if (Buffer.byteLength(join(
    copy,
    CONTROL_SOCKET,
  )) > MAX_SOCKET_PATH_BYTES) {
    throw new Error('trial copy path is too long for Unix sockets; choose a shorter temporary path')
  }

  const lease = join(
    copy,
    GUARD_FOLDER,
    'runner-trial.lock',
  )
  const token = randomBytes(32).toString('hex')
  let outside: string | undefined
  let leased = false
  const front = createServer(
    { pauseOnConnect: true },
    client => {
      client.on(
        'error',
        () => client.destroy(),
      )

      if (cleaned || !child?.connected) {
        client.destroy()

        return
      }

      child.send(
        { type: 'connection' },
        client,
        // eslint-disable-next-line othrys/object-params -- Node supplies a nullable error after handle transfer.
        error => {
          if (error) {
            client.destroy()
          }
        },
      )
    },
  )
  const probes = new Set<Server>()
  let failed: Error | undefined
  let child: ReturnType<typeof fork> | undefined
  let cleaned = false
  let retain = false

  try {
    closeSync(openSync(
      lease,
      'wx',
      0o600,
    ))
    leased = true
    const probeFolder = mkdtempSync(join(
      dirname(copy),
      'trial-probes-',
    ))
    outside = probeFolder
    front.listen({
      host: '127.0.0.1',
      port: 0,
    })
    await once(
      front,
      'listening',
    )
    const address = front.address()

    if (!address || typeof address === 'string') {
      throw new Error('trial browser listener has no TCP address')
    }

    const source = JSON.parse(readFileSync(
      join(
        copy,
        GUARD_FOLDER,
        'source.json',
      ),
      'utf8',
    )) as { home: string }
    const state = {
      token,
      port: address.port,
      build: selectedBuild,
      source: source.home,
    }
    writeFileSync(
      trialState({ copy }),
      JSON.stringify(state),
      { mode: 0o600 },
    )
    child = fork(
      join(
        import.meta.dirname,
        'runner-supervisor.ts',
      ),
      [],
      {
        execPath: sandboxCommand[0],
        execArgv: [
          ...sandboxCommand.slice(1),
          process.execPath,
          '--conditions=source',
        ],
        stdio: [
          'ignore',
          'inherit',
          'inherit',
          'ipc',
        ],
        env: {
          PATH: `${join(
            copy,
            GUARD_FOLDER,
          )}:/usr/bin:/bin:/usr/sbin:/sbin`,
          HOME: copy,
          OTHRYS_HOME: copy,
          TMPDIR: join(
            copy,
            'tmp',
          ),
          LANG: 'en_US.UTF-8',
        },
      },
    )
    const sandbox = child
    writeFileSync(
      trialState({ copy }),
      JSON.stringify({
        ...state,
        supervisorPid: sandbox.pid,
        launcherPid: process.pid,
      }),
      { mode: 0o600 },
    )
    const stop = () => sandbox.kill('SIGTERM')
    process.once(
      'SIGTERM',
      stop,
    )
    process.once(
      'SIGINT',
      stop,
    )
    sandbox.on(
      'message',
      async (message: {
        type: string
        id?: string
      }) => {
        if (message.type === 'cleaned') {
          cleaned = true
          sandbox.send({ type: 'cleanup-accepted' })

          return
        }

        if (message.type !== 'probe') {
          return
        }

        try {
          const tcp = probeListener()
          const unix = probeListener()
          probes.add(tcp)
          probes.add(unix)
          const path = join(
            probeFolder,
            `${message.id}.sock`,
          )
          tcp.listen({
            host: '127.0.0.1',
            port: 0,
          })
          unix.listen(path)
          await Promise.all([
            once(
              tcp,
              'listening',
            ),
            once(
              unix,
              'listening',
            ),
          ])
          const endpoint = tcp.address()

          if (!endpoint || typeof endpoint === 'string') {
            throw new Error('outside probe has no TCP address')
          }

          const alias = join(
            copy,
            `${message.id}-outside.sock`,
          )
          symlinkSync(
            path,
            alias,
          )
          sandbox.send({
            type: 'probe',
            id: message.id,
            port: endpoint.port,
            path,
            alias,
            pid: process.pid,
          })
        } catch (error) {
          failed = error as Error
          sandbox.kill('SIGTERM')
        }
      },
    )
    const exited = once(
      sandbox,
      'exit',
    )
    sandbox.send(
      { type: 'listener' },
      front,
    )
    const [code] = await exited
    process.off(
      'SIGTERM',
      stop,
    )

    if (!cleaned && code === 0) {
      retain = true
      const error = 'trial supervisor exited without confirming cleanup; listener and lease retained for diagnosis'
      writeFileSync(
        trialState({ copy }),
        JSON.stringify({
          ...state,
          supervisorPid: sandbox.pid,
          launcherPid: process.pid,
          error,
        }),
        { mode: 0o600 },
      )
      console.error(error)

      return 1
    }

    process.off(
      'SIGINT',
      stop,
    )

    if (failed) {
      throw failed
    }

    return typeof code === 'number' ? code : 1
  } finally {
    if (leased && outside !== undefined) {
      if (child !== undefined && !cleaned && child.exitCode === 0) {
        retain = true
      }

      if (child?.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
      }

      for (const server of probes) {
        server.close()
      }

      lock({ copy })

      if (!retain) {
        if (front.listening) {
          front.close()
        }

        rmSync(
          trialState({ copy }),
          { force: true },
        )
        rmSync(
          lease,
          { force: true },
        )
      }

      if (outside) {
        rmSync(
          outside,
          {
            recursive: true,
            force: true,
          },
        )
      }
    }
  }
}
