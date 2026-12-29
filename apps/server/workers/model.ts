import type { Harness } from '#agents/providers.ts'
import type { EventBase } from '#store/events.ts'
import type { SourceRef } from '#store/model.ts'
import type { TaskCopy } from '#projects/model.ts'

// The characters a harness's model, effort or mode flag can take.
export const AGENT_FLAG = /^[\w.:/[\]-]{1,100}$/

// queued: recorded before the send. delivery_unknown: the route could not confirm
// the send either way, so it is never resent blindly.
export type ReplyState = 'queued' | 'delivered' | 'delivery_unknown' | 'failed'

export interface AgentRef {
  provider: string
  sessionId: string
  agentId?: string
  agentType?: string
  cwd?: string
  transcriptPath?: string
  account?: string
  loginFolder?: string
  // Set when the Othrys server runs this agent itself instead of a terminal.
  host?: 'othrys'
  // An adopted native session must resume even when its transcript is unavailable.
  resume?: true
}

export type AgentSettings = Record<string, string>

export interface TerminalFacts {
  tty?: string
  pid?: string
  program?: string
  tmux?: string
  tmuxPane?: string
  herdrSession?: string
  herdrPane?: string
}

export interface Attention {
  kind: string
  key: string
  blocking: boolean
  text?: string
  answered?: string
}

export interface CardWorkerInput {
  agent: AgentConfig
  // Its account lies outside the Titan's list and was picked all the same.
  once?: boolean
  afterTurn?: boolean
  // Set atomically when the message is handed to this session.
  session?: string
  handedAt?: string
}

export const handedTo = ({
  worker,
  session,
  at,
}: {
  worker: CardWorkerInput
  session: string
  at: string
}): CardWorkerInput => ({
  ...worker,
  session,
  handedAt: at,
})

export const waitingCardInput = ({ reply }: { reply: Reply }) =>
  !!reply.worker && !reply.worker.session && reply.state === 'queued'

// A reply's latest receipt. The text stays in the log, on its queued event; a card send keeps it on the receipt
// too, so a refused or restarted send can go again under the same id.
export interface Reply {
  updatedSeq?: number
  turnStartedAt?: string
  worker?: CardWorkerInput
  accepted?: boolean
  text?: string
  context?: string
  id: string
  state: ReplyState
  resumes?: boolean
  route?: string
  detail?: string
  // When the agent's harness confirmed it took the message.
  received?: string
  sentAt?: string
  sentSeq?: number
}

export interface SteeringClaim {
  session: string
  generation: number
}

export interface SteeringAttempt {
  id: string
  at: string
  actor: string
  claim: SteeringClaim
  result: 'delivered' | 'unknown' | 'failed' | 'deferred'
  detail?: string
}

export interface SteeringAck {
  at: string
  actor: string
  claim: SteeringClaim
  outcome: 'read' | 'incorporated' | 'blocked'
  note?: string
}

export interface SteeringRecovery {
  id: string
  at: string
  claim?: SteeringClaim
  result: 'reserved' | 'delivered' | 'unknown' | 'failed' | 'deferred' | 'exhausted'
  busy?: true
  detail?: string
}

export interface SteeringMessage {
  id: string
  order: number
  text: string
  source: string
  reply?: string
  at: string
  actor: string
  queuedFor?: SteeringClaim
  attempts: SteeringAttempt[]
  recovery?: SteeringRecovery[]
  stopped?: boolean
  ack?: SteeringAck
  ackDerived?: true
}

export type SteeringEvent = EventBase & (
  | {
    type: 'task.steering.stopped'
    data: { messages: string[] }
  }
  | {
    type: 'task.steering.recovery'
    data: {
      message: string
      recovery: SteeringRecovery
    }
  }
  | {
    type: 'task.steering.queued'
    data: { message: SteeringMessage }
  }
  | {
    type: 'task.steering.notified'
    data: {
      message: string
      attempt: SteeringAttempt
    }
  }
  | {
    type: 'task.steering.handled'
    data: {
      message: string
      ack: SteeringAck
    }
  }
)

export interface AgentConfig {
  harness: Harness
  account?: string
  model?: string
  effort?: string
  mode?: string
  fast?: boolean
  quota?: 'high' | 'medium' | 'low'
}

// A task's own copy of its project: a git worktree Othrys made, or the folder the
// project's copy command printed. It is removed only once its work has landed.
export interface TaskQueue {
  session: string
  rank: number
}

// Settings a start asks for in place of its heads dispatch candidate's own.
export type StartOverride = Partial<Pick<AgentConfig, 'account' | 'model' | 'effort' | 'mode' | 'fast'>>

export interface DispatchRecord {
  level?: string
  account: string
  polis?: string
  once?: true
  model?: string
  effort?: string
  skipped: {
    who: string
    reason: string
  }[]
  lastGood: {
    account: string
    readAt: string
  }[]
  ownerQuote?: string
  warnings?: string[]
}

export interface AgentLaunch {
  dispatch?: string
  record?: DispatchRecord
  override?: StartOverride
  via: 'command' | 'hooks' | 'othrys'
  at: string
  folder?: string
  command?: string
  pid?: number
  harness?: string
}

interface NativeTurn {
  id: string
  seq: number
  resumes: number
  finishedThrough: number
}

export interface AgentSession {
  turn?: NativeTurn
  titanTurn?: NativeTurn
  turnFinishedSeq?: number
  transcriptPos?: number
  activityObservedAt?: string
  autoTitle?: import('#tasks/model.ts').AutoTitle
  titleSet?: boolean
  createdBy?: string
  title?: string
  turnStartedAt?: string
  turnEndedSeq?: number
  turnEndedAt?: string
  stopCause?: import('./activity.ts').StopCause
  id: string
  agent: AgentRef
  launch?: AgentLaunch
  launchId?: string
  lastSeen?: string
  originCardId: string
  queueCompleted?: number
  taskId: string | null
  terminal?: TerminalFacts
  settings?: AgentSettings
  activity?: string
  sessionActivity?: string
  workingSince?: string
  stoppedAt?: string
  attention: Attention[]
  sourceRefs: SourceRef[]
}

export interface SessionObservation {
  activity?: string
  attention?: Attention[]
}

export type SessionObservedEvent = EventBase & {
  type: 'session.observed'
  data: SessionObservation & { session: string }
}

export type SessionEvent = EventBase & {
  type: 'task.session'
  data: {
    session: string
    replaces?: string
    before: string | null
    after: string | null
    brief?: string
    nativeEpoch?: string
    working?: boolean
    started?: {
      agent: AgentRef
      settings: AgentSettings
    }
    handoff?: {
      folder: string
      copy?: TaskCopy
    }
  }
}

export interface DispatchProposal {
  token: string
  // rule and account proposals hold whole files from before heads dispatch took patches.
  kind: 'dispatch' | 'rule' | 'account' | 'command'
  shared: boolean
  before: string
  value: string
  summary: string
  status?: 'applying' | 'failed'
  error?: string
}
