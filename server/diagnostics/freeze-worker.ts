import { Session } from 'node:inspector'
import type { Debugger } from 'node:inspector'
import { parentPort, workerData } from 'node:worker_threads'

export interface FreezeWorkerData {
  beat: Int32Array
  thresholdMs: number
  pollMs: number
  pauseWaitMs: number
  maxStacks: number
  maxFrames: number
  pathSegments: number
}

export type FreezeMessage = {
  blockedMs: number
  stacks: {
    // How long the thread had been silent when the stack was read.
    afterMs: number
    // How long the pause took to land; a long wait means the thread was in a native call.
    waitedMs: number
    stack: string[]
  }[]
}

const {
  beat,
  thresholdMs,
  pollMs,
  pauseWaitMs,
  maxStacks,
  maxFrames,
  pathSegments,
} = workerData as FreezeWorkerData

const session = new Session()
session.connectToMainThread()

// A paused frame names its script by id; enabling the debugger reports every script's URL.
const scriptUrls = new Map<string, string>()
session.on(
  'Debugger.scriptParsed',
  ({ params }) => scriptUrls.set(
    params.scriptId,
    params.url,
  ),
)

const post = <T>({
  method,
  params,
}: {
  method: string
  params?: object
}) => new Promise<T>((
  resolve,
  reject,
) => {
  session.post(
    method,
    params,
    // eslint-disable-next-line othrys/object-params -- inspector.Session.post owns its callback signature.
    (
      error,
      result,
    ) => error ? reject(error) : resolve(result as T),
  )
})

const frameLabel = ({ frame }: { frame: Debugger.CallFrame }) => {
  const path = (scriptUrls.get(frame.location.scriptId) ?? '').split('/').slice(-pathSegments)
    .join('/')

  return `${frame.functionName || '(anonymous)'} ${path}:${frame.location.lineNumber + 1}`
}

// Pauses the main thread at its next safe point and reads where it stopped. A thread stuck in a native call
// pauses only once that call returns, so the wait is bounded and the sample says how late it came.
async function mainThreadStack() {
  const startedAt = performance.now()
  let stack: string[] | undefined

  await post({ method: 'Debugger.enable' })

  try {
    const paused = new Promise<Debugger.PausedEventDataType>(resolve => {
      session.once(
        'Debugger.paused',
        ({ params }) => resolve(params),
      )
    })
    await post({ method: 'Debugger.pause' })
    const stopped = await Promise.race([
      paused,
      new Promise<undefined>(resolve => {
        setTimeout(
          resolve,
          pauseWaitMs,
        )
      }),
    ])
    stack = stopped?.callFrames.slice(
      0,
      maxFrames,
    ).map(frame => frameLabel({ frame }))
  } finally {
    await post({ method: 'Debugger.resume' }).catch(() => {})
    await post({ method: 'Debugger.disable' }).catch(() => {})
  }

  return {
    stack,
    waitedMs: Math.round(performance.now() - startedAt),
  }
}

let lastBeat = Atomics.load(
  beat,
  0,
)
let changedAt = performance.now()
let sampledAt = 0
let stacks: Extract<FreezeMessage, { stacks: unknown }>['stacks'] = []
let sampling = false

const finish = ({ blockedMs }: { blockedMs: number }) => {
  if (stacks.length > 0) {
    parentPort?.postMessage({
      blockedMs,
      stacks,
    } satisfies FreezeMessage)
  }

  stacks = []
}

setInterval(
  async () => {
    const now = performance.now()
    const current = Atomics.load(
      beat,
      0,
    )

    if (current !== lastBeat) {
      lastBeat = current
      finish({ blockedMs: Math.round(now - changedAt) })
      changedAt = now

      return
    }

    const sinceBeat = now - changedAt
    const due = now - sampledAt >= thresholdMs

    if (sampling || sinceBeat < thresholdMs || !due || stacks.length >= maxStacks) {
      return
    }

    sampling = true
    sampledAt = now

    try {
      const sample = await mainThreadStack()

      if (sample.stack) {
        stacks.push({
          afterMs: Math.round(sinceBeat),
          waitedMs: sample.waitedMs,
          stack: sample.stack,
        })
      }
    } finally {
      sampling = false
    }
  },
  pollMs,
)
