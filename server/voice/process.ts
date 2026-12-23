import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { log } from '#core/diagnostics.ts'
import { canonical } from '#store/paths.ts'
import { processOwner, processStart } from '#store/process-identity.ts'
import { othrysHome, privateDir, replaceFile } from '#store/storage.ts'
import { observeVoiceLine } from './observability.ts'
import { VOICE_API_VERSION } from './protocol.ts'

const START_TIMEOUT_MS = 20_000
const LISTEN_TIMEOUT_MS = 5000
const STOP_TIMEOUT_MS = 5000
const STOP_POLL_MS = 50
const MAX_READY_BYTES = 4096
const MAX_LINE_CHARS = 4096
// Longer than a restart or an upgrade keeps Othrys away.
const EXIT_WITHOUT_OTHRYS_SECONDS = 600

interface VoiceProcess {
  pid: number
  start: string
  home: string
  url: string
  program: string
  apiVersion: number
}

const home = () => canonical({ path: othrysHome() }) ?? othrysHome()

const recordPath = () => join(
  othrysHome(),
  'voice',
  'server',
  'running.json',
)

function listenerUrl({ value }: { value: unknown }): string {
  const url = new URL(String(value))

  if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:') {
    throw new Error('invalid voice server address')
  }

  return url.origin
}

function readRecord(): VoiceProcess | undefined {
  try {
    const saved = JSON.parse(readFileSync(
      recordPath(),
      'utf8',
    )) as Partial<Record<keyof VoiceProcess, unknown>> | null
    const validPid = typeof saved?.pid === 'number' && Number.isSafeInteger(saved.pid) && saved.pid > 0
    const validStart = typeof saved?.start === 'string' && saved.start.length > 0

    if (!validPid || !validStart || typeof saved?.program !== 'string' || typeof saved.apiVersion !== 'number') {
      return undefined
    }

    return {
      pid: saved.pid as number,
      start: saved.start as string,
      home: String(saved.home),
      url: listenerUrl({ value: saved.url }),
      program: saved.program,
      apiVersion: saved.apiVersion,
    }
  } catch {
    return undefined
  }
}

async function isOurs({
  pid,
  start,
}: Pick<VoiceProcess, 'pid' | 'start'>): Promise<boolean> {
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

// The voice server this home started, while that same process still runs. A copied home finds none.
export async function findVoiceProcess(): Promise<VoiceProcess | undefined> {
  const record = readRecord()

  if (record?.home !== home() || !await isOurs(record)) {
    return undefined
  }

  return record
}

export async function programChecksum({ path }: { path: string }): Promise<string> {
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
      () => fail({ message: 'voice server startup timed out' }),
      START_TIMEOUT_MS,
    )
    const aborted = () => fail({ message: 'voice server is stopped' })
    signal.addEventListener(
      'abort',
      aborted,
      { once: true },
    )
    child.once(
      'error',
      () => fail({ message: 'voice server is not installed; build or install the voice server' }),
    )
    child.once(
      'exit',
      () => fail({ message: 'voice server stopped' }),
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
          fail({ message: 'invalid voice server startup response' })
        }
      },
    )
  })
}

export async function startVoiceProcess({
  binary,
  program,
  signal,
}: {
  binary: string
  program: string
  signal: AbortSignal
}): Promise<VoiceProcess> {
  const command = [
    binary,
    '--port',
    '0',
    '--exit-without-clients',
    String(EXIT_WITHOUT_OTHRYS_SECONDS),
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
      operation: 'voice.process.scope',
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
    throw new Error('voice server stopped')
  }

  const started = {
    ...launched,
    start,
    home: home(),
    program,
    apiVersion: VOICE_API_VERSION,
  }
  privateDir({
    dir: join(
      othrysHome(),
      'voice',
      'server',
    ),
  })
  replaceFile({
    path: recordPath(),
    text: JSON.stringify(started),
  })

  return started
}

export async function stopVoiceProcess(): Promise<void> {
  const running = await findVoiceProcess()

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
    recordPath(),
    { force: true },
  )
}

// Listens to the voice server's events, which also tells it that Othrys is there. Resolves `ended` when they stop.
export async function followVoiceProcess({
  url,
  signal,
}: {
  url: string
  signal: AbortSignal
}): Promise<{ ended: Promise<void> }> {
  const silent = new AbortController()
  const timer = setTimeout(
    () => silent.abort(),
    LISTEN_TIMEOUT_MS,
  )
  const response = await fetch(
    `${url}/voice/events`,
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
    throw new Error('voice server does not send its events')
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
      lines.forEach(line => observeVoiceLine({ line }))

      if (text.length > MAX_LINE_CHARS) {
        text = ''
      }
    }
  }

  return { ended: listen().catch(() => undefined) }
}
