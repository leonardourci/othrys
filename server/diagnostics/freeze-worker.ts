import type { Debugger } from 'node:inspector'
import { Session } from 'node:inspector/promises'
import { clearTimeout, setTimeout } from 'node:timers'
import { parentPort, workerData } from 'node:worker_threads'
import { TEXT_MAX, type LogLine } from '#core/log-line.ts'

const FREEZE_MS = 200
const STACK_EVERY_MS = 500
const PAUSE_TIMEOUT_MS = 2000
const MAX_STACKS = 2
const MAX_FRAMES = 12
const PATH_SEGMENTS = 3

export interface FreezeWorkerData {
  beat: Int32Array
  pollMs: number
}

type FreezeStacks = NonNullable<LogLine['stacks']>

export type FreezeMessage = 'ready' | { error: unknown } | {
  blockedMs: number
  stacks: FreezeStacks
}

const {
  beat,
  pollMs,
} = workerData as FreezeWorkerData

const scriptUrls = new Map<string, string>()
let session: Session | undefined
let debuggerEnabled: Promise<unknown> | undefined
let awaitingPause: (({ frames }: { frames: Debugger.CallFrame[] }) => void) | undefined

// Enabling the debugger makes V8 walk the whole heap and slows the server while it is on, so a freeze
// turns it on for its samples and the end of the freeze turns it off.
function openSession(): Session {
  if (session) {
    return session
  }

  const opened = new Session()
  session = opened
  opened.connectToMainThread()
  opened.on(
    'Debugger.scriptParsed',
    ({ params }) => scriptUrls.set(
      params.scriptId,
      params.url,
    ),
  )
  opened.on(
    'Debugger.paused',
    ({ params }) => {
      const waiting = awaitingPause
      awaitingPause = undefined

      if (waiting) {
        waiting({ frames: params.callFrames })

        return
      }

      opened.post('Debugger.resume').catch(() => {})
    },
  )
  debuggerEnabled = opened.post('Debugger.enable')
  debuggerEnabled.catch(() => {})

  return opened
}

function closeSession() {
  session?.disconnect()
  session = undefined
  debuggerEnabled = undefined
  awaitingPause = undefined
  scriptUrls.clear()
}

async function mainThreadStack({ expectedBeat }: { expectedBeat: number }) {
  const active = openSession()
  await debuggerEnabled
  const startedAt = performance.now()
  let timer: NodeJS.Timeout | undefined

  const capture = async () => {
    const currentBeat = Atomics.load(
      beat,
      0,
    )

    if (currentBeat !== expectedBeat) {
      return
    }

    const paused = new Promise<Debugger.CallFrame[]>(resolve => {
      awaitingPause = ({ frames }) => resolve(frames)
    })
    await active.post('Debugger.pause')
    const callFrames = await paused
    const waitedMs = Math.round(performance.now() - startedAt)
    await active.post('Debugger.resume')
    const frames = callFrames.slice(
      0,
      MAX_FRAMES,
    )
    const stack = frames.map(frame => {
      const url = scriptUrls.get(frame.location.scriptId) ?? ''
      const path = url.split(/[?#]/u)[0].split('/').slice(-PATH_SEGMENTS)
        .join('/')
      const label = `${frame.functionName || '(anonymous)'} ${path}:${frame.location.lineNumber + 1}`

      return label.slice(
        0,
        TEXT_MAX,
      )
    })

    return {
      stack,
      waitedMs,
    }
  }

  try {
    const timeout = new Promise<undefined>(resolve => {
      timer = setTimeout(
        () => resolve(undefined),
        PAUSE_TIMEOUT_MS,
      )
    })

    return await Promise.race([
      capture(),
      timeout,
    ])
  } finally {
    clearTimeout(timer)
    awaitingPause = undefined
  }
}

let lastBeat = Atomics.load(
  beat,
  0,
)
let changedAt = performance.now()
let sampledAt = changedAt
let stacks: FreezeStacks = []
let sampling = false
let recoveredAt: number | undefined

parentPort?.postMessage('ready' satisfies FreezeMessage)
setInterval(
  async () => {
    const now = performance.now()
    const current = Atomics.load(
      beat,
      0,
    )

    if (sampling) {
      if (current !== lastBeat && recoveredAt === undefined) {
        recoveredAt = now
      }

      return
    }

    if (current !== lastBeat) {
      closeSession()

      if (sampledAt > changedAt) {
        parentPort?.postMessage({
          blockedMs: Math.round((recoveredAt ?? now) - changedAt),
          stacks,
        } satisfies FreezeMessage)
        stacks = []
      }

      lastBeat = current
      recoveredAt = undefined
      changedAt = now
      sampledAt = now

      return
    }

    const interval = sampledAt > changedAt ? STACK_EVERY_MS : FREEZE_MS

    if (stacks.length >= MAX_STACKS) {
      closeSession()

      return
    }

    if (now - sampledAt < interval) {
      return
    }

    sampling = true
    sampledAt = now

    try {
      const sample = await mainThreadStack({ expectedBeat: current })

      if (sample) {
        stacks.push({
          afterMs: Math.round(now - changedAt),
          ...sample,
        })
      }
    } catch (error) {
      closeSession()
      parentPort?.postMessage({ error } satisfies FreezeMessage)
    } finally {
      sampling = false
    }
  },
  pollMs,
)
