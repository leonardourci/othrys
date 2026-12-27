import type { Debugger } from 'node:inspector'
import { Session } from 'node:inspector/promises'
import { clearTimeout, setTimeout } from 'node:timers'
import { parentPort, workerData } from 'node:worker_threads'
import { TEXT_MAX, type LogLine } from './log-line.ts'
import { readFlushes } from '#store/flush.ts'

const FREEZE_MS = 200
// KEEP: a look holds the main thread longer the more memory it uses, so a short stop is only timed.
const LOOK_AFTER_MS = 1000
const STACK_EVERY_MS = 500
const PAUSE_TIMEOUT_MS = 2000
const MAX_STACKS = 2
const MAX_FRAMES = 12
const PATH_SEGMENTS = 3
const US_PER_MS = 1000

export interface FreezeWorkerData {
  beat: Int32Array
  flushTotals: BigInt64Array
  pollMs: number
}

type FreezeStacks = NonNullable<LogLine['stacks']>

type FreezeUse = Required<Pick<LogLine, 'cpuMs' | 'systemMs' | 'pageIns' | 'preemptions' | 'flushMs' | 'flushes'>>

export type FreezeMessage = 'ready' | { error: unknown } | {
  blockedMs: number
  used: FreezeUse
  stacks: FreezeStacks
}

const {
  beat,
  flushTotals,
  pollMs,
} = workerData as FreezeWorkerData

const scriptUrls = new Map<string, string>()
let session: Session | undefined
let debuggerEnabled: Promise<unknown> | undefined
let awaitingPause: (({ frames }: { frames: Debugger.CallFrame[] }) => void) | undefined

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
  const startedAt = performance.now()
  let timer: NodeJS.Timeout | undefined

  const capture = async () => {
    await debuggerEnabled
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

    const sample = await Promise.race([
      capture(),
      timeout,
    ])

    if (!sample) {
      closeSession()
    }

    return sample
  } finally {
    clearTimeout(timer)
    awaitingPause = undefined
  }
}

const readUsage = () => ({
  ...process.resourceUsage(),
  flushed: readFlushes({ totals: flushTotals }),
})

type Usage = ReturnType<typeof readUsage>

function usedBetween({
  before,
  now,
}: {
  before: Usage
  now: Usage
}): FreezeUse {
  const systemUs = now.systemCPUTime - before.systemCPUTime
  const userUs = now.userCPUTime - before.userCPUTime

  return {
    cpuMs: Math.round((userUs + systemUs) / US_PER_MS),
    systemMs: Math.round(systemUs / US_PER_MS),
    pageIns: now.majorPageFault - before.majorPageFault,
    preemptions: now.involuntaryContextSwitches - before.involuntaryContextSwitches,
    flushMs: Math.round((now.flushed.us - before.flushed.us) / US_PER_MS),
    flushes: now.flushed.count - before.flushed.count,
  }
}

let lastBeat = Atomics.load(
  beat,
  0,
)
let changedAt = performance.now()
let usageAtChange = readUsage()
let sampledAt = changedAt
let stacks: FreezeStacks = []
let sampling = false
let frozen = false
let recoveredAt: number | undefined
let usageAtRecovery: Usage | undefined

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
        usageAtRecovery = readUsage()
      }

      return
    }

    if (current !== lastBeat) {
      closeSession()

      if (frozen) {
        parentPort?.postMessage({
          blockedMs: Math.round((recoveredAt ?? now) - changedAt),
          used: usedBetween({
            before: usageAtChange,
            now: usageAtRecovery ?? readUsage(),
          }),
          stacks,
        } satisfies FreezeMessage)
        stacks = []
      }

      frozen = false
      lastBeat = current
      recoveredAt = undefined
      usageAtRecovery = undefined
      changedAt = now
      usageAtChange = readUsage()
      sampledAt = now

      return
    }

    frozen = now - changedAt >= FREEZE_MS
    const interval = sampledAt > changedAt ? STACK_EVERY_MS : LOOK_AFTER_MS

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
