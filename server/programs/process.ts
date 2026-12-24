import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { log } from '#core/diagnostics.ts'
import { canonical } from '#store/paths.ts'
import { processOwner, processStart } from '#store/process-identity.ts'
import { othrysHome, privateDir, replaceFile } from '#store/storage.ts'

const START_TIMEOUT_MS = 20_000
const LISTEN_TIMEOUT_MS = 5000
const STOP_TIMEOUT_MS = 5000
const STOP_POLL_MS = 50
const MAX_READY_BYTES = 4096
const MAX_LINE_CHARS = 4096
// Longer than a restart or an upgrade keeps Othrys away.
const EXIT_WITHOUT_OTHRYS_SECONDS = 600

export interface ProgramProcess {
  pid: number
  start: string
  home: string
  url: string
  checksum: string
  apiVersion: number
}

const home = () => canonical({ path: othrysHome() }) ?? othrysHome()

const programFolder = ({ name }: { name: string }) => join(
  othrysHome(),
  name,
  'server',
)

const recordPath = ({ name }: { name: string }) => join(
  programFolder({ name }),
  'running.json',
)

function listenerUrl({ value }: { value: unknown }): string {
  const url = new URL(String(value))

  if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:') {
    throw new Error('invalid program address')
  }

  return url.origin
}

function readRecord({ name }: { name: string }): ProgramProcess | undefined {
  try {
    const saved = JSON.parse(readFileSync(
      recordPath({ name }),
      'utf8',
    )) as Partial<Record<keyof ProgramProcess, unknown>> | null
    const validPid = typeof saved?.pid === 'number' && Number.isSafeInteger(saved.pid) && saved.pid > 0
    const validStart = typeof saved?.start === 'string' && saved.start.length > 0

    if (!validPid || !validStart || typeof saved?.checksum !== 'string' || typeof saved.apiVersion !== 'number') {
      return undefined
    }

    return {
      pid: saved.pid as number,
      start: saved.start as string,
      home: String(saved.home),
      url: listenerUrl({ value: saved.url }),
      checksum: saved.checksum,
      apiVersion: saved.apiVersion,
    }
  } catch {
    return undefined
  }
}

async function isOurs({
  pid,
  start,
}: Pick<ProgramProcess, 'pid' | 'start'>): Promise<boolean> {
  return await processStart({ pid }) === start && await processOwner({ pid }) === process.getuid?.()
}

const kill = ({
  pid,
  signal,
}: {
  pid: number
  signal: NodeJS.Signals
}) => {
  try {
    process.kill(
      pid,
      signal,
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error
    }
  }
}

// The program this home started, while that same process still runs. A copied home finds none.
export async function findProcess({ name }: { name: string }): Promise<ProgramProcess | undefined> {
  const record = readRecord({ name })

  if (record?.home !== home() || !await isOurs(record)) {
    return undefined
  }

  return record
}

export async function fileChecksum({ path }: { path: string }): Promise<string> {
  const hash = createHash('sha256')

  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }

  return hash.digest('hex')
}

// systemd ends everything in a service's group with the service, so there the program gets a group of its own.
const SCOPE = [
  'systemd-run',
  '--user',
  '--scope',
  '--collect',
  '--quiet',
]

function launch({
  command,
  signal,
}: {
  command: string[]
  signal: AbortSignal
}): Promise<{
  pid: number
  url: string
}> {
  const [
    program,
    ...args
  ] = command
  const child = spawn(
    program,
    args,
    {
      detached: true,
      windowsHide: true,
      stdio: [
        'ignore',
        'pipe',
        'ignore',
      ],
    },
  )

  return new Promise((
    resolve,
    reject,
  ) => {
    const fail = ({ message }: { message: string }) => {
      clearTimeout(timer)
      child.kill()
      reject(new Error(message))
    }

    const timer = setTimeout(
      () => fail({ message: 'startup timed out' }),
      START_TIMEOUT_MS,
    )
    const aborted = () => fail({ message: 'Othrys is stopping' })
    signal.addEventListener(
      'abort',
      aborted,
      { once: true },
    )
    child.once(
      'error',
      () => fail({ message: 'the program is not installed' }),
    )
    child.once(
      'exit',
      () => fail({ message: 'the program stopped' }),
    )
    let text = ''
    child.stdout.on(
      'data',
      (bytes: Buffer) => {
        text += bytes.toString()
        const newline = text.indexOf('\n')

        if (newline < 0 && text.length <= MAX_READY_BYTES) {
          return
        }

        try {
          const ready = JSON.parse(text.slice(
            0,
            newline,
          )) as { url: unknown }
          const url = listenerUrl({ value: ready.url })
          clearTimeout(timer)
          signal.removeEventListener(
            'abort',
            aborted,
          )
          child.removeAllListeners('exit')
          child.stdout.destroy()
          child.unref()
          resolve({
            pid: child.pid!,
            url,
          })
        } catch {
          fail({ message: 'invalid startup response' })
        }
      },
    )
  })
}

export async function startProcess({
  name,
  apiVersion,
  binary,
  checksum,
  signal,
}: {
  name: string
  apiVersion: number
  binary: string
  checksum: string
  signal: AbortSignal
}): Promise<ProgramProcess> {
  const command = [
    binary,
    '--port',
    '0',
    '--exit-without-clients',
    String(EXIT_WITHOUT_OTHRYS_SECONDS),
    '--no-log-files',
  ]
  const underSystemd = process.platform === 'linux' && process.env.INVOCATION_ID !== undefined
  const scoped = underSystemd ? await launch({
    command: [
      ...SCOPE,
      ...command,
    ],
    signal,
  }).catch(error => {
    log({
      operation: `${name}.process.scope`,
      level: 'warn',
      error,
    })

    return undefined
  }) : undefined
  const launched = scoped ?? await launch({
    command,
    signal,
  })
  const start = await processStart({ pid: launched.pid })

  if (!start) {
    throw new Error('the program stopped')
  }

  const started = {
    ...launched,
    start,
    home: home(),
    checksum,
    apiVersion,
  }
  privateDir({ dir: programFolder({ name }) })
  replaceFile({
    path: recordPath({ name }),
    text: JSON.stringify(started),
  })

  return started
}

export async function stopProcess({ name }: { name: string }): Promise<void> {
  const running = await findProcess({ name })

  if (running) {
    const deadline = Date.now() + STOP_TIMEOUT_MS
    kill({
      pid: running.pid,
      signal: 'SIGTERM',
    })

    while (await isOurs(running)) {
      if (Date.now() > deadline) {
        kill({
          pid: running.pid,
          signal: 'SIGKILL',
        })
        break
      }

      await delay(STOP_POLL_MS)
    }
  }

  rmSync(
    recordPath({ name }),
    { force: true },
  )
}

// Listens to the program's events, which also tells it that Othrys is there. Resolves `ended` when they stop.
export async function followProcess({
  url,
  observe,
  signal,
}: {
  url: string
  observe({ line }: { line: string }): void
  signal: AbortSignal
}): Promise<{ ended: Promise<void> }> {
  const silent = new AbortController()
  const timer = setTimeout(
    () => silent.abort(),
    LISTEN_TIMEOUT_MS,
  )
  const response = await fetch(
    url,
    {
      method: 'POST',
      signal: AbortSignal.any([
        signal,
        silent.signal,
      ]),
    },
  ).finally(() => clearTimeout(timer))

  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('the program does not send its events')
  }

  const events = response.body

  const listen = async () => {
    const decoder = new TextDecoder()
    let text = ''

    for await (const bytes of events) {
      text += decoder.decode(
        bytes,
        { stream: true },
      )
      const lines = text.split('\n')
      text = lines.pop() ?? ''
      lines.forEach(line => observe({ line }))

      if (text.length > MAX_LINE_CHARS) {
        text = ''
      }
    }
  }

  return { ended: listen().catch(() => undefined) }
}
