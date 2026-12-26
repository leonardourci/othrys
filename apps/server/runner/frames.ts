import type { ProviderId } from '#agents/providers.ts'
import type { HandedOverLine } from '#diagnostics/diagnostics.ts'
import type { HostedEvent, HostedInput, HostedSession, NativeWork, ProcessEnd, Provider } from '#agents/provider.ts'
import type { SessionRequest } from '#workers/session-seam.ts'

// Both sides name it in their first frame; a frame that means something else takes a new number.
export const PROTOCOL = 1

export type Hello = {
  type: 'hello'
  protocol: number
  token: string
}

// A session an earlier Othrys left in the runner.
export type HeldSummary = OpenedSession & {
  session: string
  provider: ProviderId
  // Inputs its agent has or had.
  given: string[]
  processes: {
    process: string
    pid?: number
  }[]
}

export type Greeting = {
  type: 'welcome'
  protocol: number
  version: string
  sessions: HeldSummary[]
}

// A line of the runner's own, which Othrys writes into its logs.
export type LogFrame = {
  type: 'log'
  line: HandedOverLine
}

export type SessionOptions = Omit<Parameters<Provider['open']>[0], 'main' | 'signal' | 'spawned'>

export type OpenedSession = Pick<HostedSession, 'id' | 'path'>

export interface FrameError {
  message: string
  code?: string
}

// Othrys names each session when it opens it. `call` and `question` pair an answer with what asked for it.
export type ToRunner = {
  type: 'open'
  call: string
  session: string
  provider: ProviderId
  options: SessionOptions
  answers: SessionRequest['kind'][]
} | {
  type: 'run' | 'close'
  session: string
} | {
  // Another Othrys takes the session over: it hears of every turn not saved yet, and then what happens.
  type: 'attach'
  session: string
} | {
  // The turn and all before it are in Othrys's logs.
  type: 'saved'
  session: string
  turn: string
} | {
  // Answers one `next`; without an input there are no more.
  type: 'input'
  session: string
  input?: HostedInput
  error?: FrameError
} | {
  type: 'interrupt'
  call: string
  session: string
  cancelQueued: boolean
} | {
  type: 'set'
  call: string
  session: string
  setting: string
  value: string
} | {
  type: 'commands'
  call: string
  session: string
} | {
  type: 'answer'
  question: string
  text?: string
  error?: FrameError
}

export type FromRunner = {
  type: 'done'
  call: string
  value?: unknown
  error?: FrameError
} | {
  // The agent can take another input.
  type: 'next'
  session: string
} | {
  type: 'event'
  session: string
  event: HostedEvent
  // The session's work when the event was sent; streamed text leaves it out.
  work?: NativeWork
} | {
  type: 'ended'
  session: string
  error?: FrameError
} | {
  type: 'ask'
  question: string
  session: string
  request: SessionRequest
} | {
  type: 'spawned'
  session: string
  process: string
  pid?: number
} | {
  // The process closed its output or exited although nobody asked it to stop.
  type: 'process-ending'
  session: string
  process: string
} | {
  type: 'process-exited'
  process: string
  code: ProcessEnd['code']
  signal: ProcessEnd['signal']
}

export function frameError({ error }: { error: unknown }): FrameError {
  const message = error instanceof Error ? error.message : String(error)
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined

  return {
    message,
    code,
  }
}

export const errorOf = ({ error }: { error: FrameError }): Error => Object.assign(
  new Error(error.message),
  error.code === undefined ? {} : { code: error.code },
)
