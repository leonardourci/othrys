import type { Debugger } from 'node:inspector'
import { Session } from 'node:inspector/promises'
import { clearTimeout, setTimeout } from 'node:timers'
import { parentPort, workerData } from 'node:worker_threads'
import { TEXT_MAX, type LogLine } from '#core/log-line.ts'

const FREEZE_MS = 200
const STACK_EVERY_MS = 500
const PAUSE_TIMEOUT_MS = 2000
const MAX_STACKS = 10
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

const session = new Session()
const scriptUrls = new Map<string, string>()
let awaitingPause: ((frames: Debugger.CallFrame[]) => void) | undefined

session.connectToMainThread()
session.on(
  'Debugger.scriptParsed',
  ({ params }) => scriptUrls.set(
    params.scriptId,
    params.url,
  ),
)
session.on(
  'Debugger.paused',
  ({ params }) => {
    const waiting = awaitingPause
    awaitingPause = undefined

    if (waiting) {
      waiting(params.callFrames)

      return
    }

    session.post('Debugger.resume').catch(() => {})
  },
)
// Enabling the debugger makes V8 walk the whole heap, so it is done once, while the heap is small.
const debuggerEnabled = session.post('Debugger.enable')
debuggerEnabled.catch(() => {})

async function mainThreadStack({ expectedBeat }: { expectedBeat: number }) {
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
      awaitingPause = resolve
    })
    await session.post('Debugger.pause')
    const callFrames = await paused
    const waitedMs = Math.round(performance.now() - startedAt)
    await session.post('Debugger.resume')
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

    if (now - sampledAt < interval || stacks.length >= MAX_STACKS) {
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
      parentPort?.postMessage({ error } satisfies FreezeMessage)
    } finally {
      sampling = false
    }
  },
  pollMs,
)
