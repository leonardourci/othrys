import type { SourceNote } from '#tasks/model.ts'
import type { ChildProcess } from 'node:child_process'
import type { Stats } from 'node:fs'
import type { HelperUsageTotal } from '#routine-helper/state.ts'
import type { AgentRef, AgentSettings } from '#workers/model.ts'
import type { MainAnswers } from '#workers/session-seam.ts'

export type HostedText = {
  type: 'text'
  id: string
  text: string
  append?: boolean
}
export type PlanWindow = {
  label: string
  used: number
  resetsAt?: string
}
// What the session knows about its own size and spend; any field may be unknown.
export type HostedUsage = {
  type: 'usage'
  used?: number
  inputTokens?: number
  window?: number
  cost?: number
  plan?: string
  // Plan windows the agent reported itself, by label; a later report replaces the same label.
  limits?: PlanWindow[]
}
export type UsageReading = Omit<HostedUsage, 'type'>
export type HostedQuota = {
  type: 'quota'
  blocked: boolean
  limit: string
  until?: string
}
export type AgentUsage = {
  who: {
    provider: string
    icon: string
    model?: string
    account?: string
    plan?: string
  }
  context?: {
    used: number
    window?: number
    left?: number
    source: 'reported'
  }
  recorded: {
    tokens?: number
    cost?: number
    worker?: number
    titan?: number
    unavailable: number
    sharedTitan: boolean
  }
  windows: PlanWindow[]
  unavailable?: string
  helper?: HelperUsageTotal
  combinedCost?: number
}
export interface RecordedUsage {
  at?: string
  tokens: number
  tasks: string[]
}
export interface TranscriptUsageReader {
  rows: RecordedUsage[]
  messages: Map<string, number>
  previousTotal: number
  tasks: string[]
  current: UsageReading
}

const named = ({ label }: PlanWindow) => label.toLowerCase()

// A window in `over` takes the place of the same label in `base`, whatever its case; new labels go last.
export const mergeWindows = ({
  base,
  over,
}: {
  base: PlanWindow[]
  over: PlanWindow[]
}): PlanWindow[] => [
  ...base.map(window => over.find(limit => named(limit) === named(window)) ?? window),
  ...over.filter(limit => !base.some(window => named(window) === named(limit))),
]
// A tool call the agent started, or its result arriving; while one runs the agent is busy, not quiet.
export type HostedTool = {
  tool?: string
  type: 'tool'
  id: string
  running: boolean
}
export type HostedThinking = {
  type: 'thinking'
  id: string
  running: boolean
}
export type HostedCompaction = {
  type: 'compaction'
  id: string
  state: 'running' | 'done' | 'failed' | 'cancelled'
  trigger: 'manual' | 'auto'
  error?: string
  unsupported?: true
}
export type HostedImage = {
  path: string
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
  digest: string
}
export type HostedInput = {
  id: string
  text: string
  images: HostedImage[]
  ownerMessageId?: string
  // What Othrys tells the agent before this input, such as the open work.
  context?: string
  // What Othrys keeps with this input; an Othrys that takes the session over gets it back.
  note?: unknown
}
export type InputReceipt = {
  inputId: string
  error?: string
  // refused: the provider did not give this input to the agent; stopped says an owner Stop cancelled it.
  phase: 'queued' | 'taken' | 'confirmed' | 'carried' | 'settled' | 'refused' | 'unknown'
  turn?: string
  // When the harness took the input, by its own record; without it, the receipt's arrival is that moment.
  at?: string
  stopped?: true
  // The refused input's context, which the next input carries.
  context?: string
}
export type NativeWork = {
  runningTurns: string[]
  runningTools: string[]
  unsettledInputs: string[]
  pendingControls: string[]
  queue: {
    knowledge: 'known'
    count: number
  } | { knowledge: 'unknown' }
  background: {
    knowledge: 'known'
    tasks: {
      id: string
      type: string
    }[]
  } | {
    knowledge: 'unknown'
    reason: string
  }
}
export type TurnOutcome = {
  turn: string
  inputIds: string[]
  status: 'completed' | 'interrupted' | 'failed'
  stoppedProcesses?: number[]
  // The session ended during this turn.
  cut?: true
  at: string
  assistant: {
    id: string
    text: string
  }[]
  result?: string
  structured?: unknown
  usage?: Omit<HostedUsage, 'type'>
  error?: string
  errorShown?: true
}
export type HostedFact = {
  type: 'input'
  receipt: InputReceipt
} | {
  type: 'turn-ended'
  outcome: TurnOutcome
} | {
  type: 'ended'
  reason: 'closed' | 'failed'
  error?: string
} | {
  // An input an earlier Othrys handed over.
  type: 'given'
  input: string
  note?: unknown
} | {
  // What follows happens now; everything before it an earlier Othrys may have read already.
  type: 'caught-up'
}
// carried: the message the agent took last, mid-turn, opens its next turn instead of joining this one.
export type HostedEvent = 'working' | 'finished' | 'carried' | HostedText | {
  type: 'structured'
  value: unknown
} | HostedUsage | HostedQuota | HostedTool | HostedThinking | HostedCompaction | HostedFact | {
  type: 'work'
  work: NativeWork
}
export interface ProcessEnd {
  code: number | null
  signal: NodeJS.Signals | null
}

// A command the harness runs before a tool, which may refuse the call.
export interface ToolHook {
  matcher: string
  hooks: {
    type: 'command'
    command: string
    args: string[]
    timeout: number
    if?: string
  }[]
}

// A command line tool the owner set up as an agent.
export interface CommandAgent {
  label: string
  command: string[]
  models: string[]
}

// An agent's process as Othrys follows it, wherever it was started.
export interface AgentProcess extends Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode'> {
  once(event: 'exit', listener: () => void): unknown
}

export interface HostedSession {
  toolsRevision?: string
  // Its agent goes on while Othrys restarts.
  outlivesOthrys?: true
  // How the agent's process ends, once its output or the process ended without Othrys asking.
  processEnd?(): Promise<ProcessEnd> | undefined
  id: string
  path?: string
  run({
    input,
    observe,
  }: {
    input: AsyncIterable<HostedInput>
    // Runs before bounded viewer queues. A failure reason stops the session.
    observe?({ event }: { event: HostedEvent }): string | void
  }): AsyncIterable<HostedEvent>
  snapshot(): {
    work: NativeWork
    outcome?: TurnOutcome
  }
  set({
    setting,
    value,
  }: {
    setting: string
    value: string
  }): Promise<void>
  // Ends the running turn early; the session stays open for the next message.
  interrupt({ cancelQueued }: { cancelQueued: boolean }): Promise<void>
  // Othrys has the turn and all before it in its logs.
  saved?({ turn }: { turn: string }): void
  commands?(): Promise<{
    name: string
    description: string
    builtin?: boolean
  }[]>
  close(): void | Promise<void>
}

export interface ModelOption {
  value: string
  label: string
  resolvedModel?: string
  isDefault?: boolean
  defaultEffort?: string
  efforts?: string[]
  // The model has a Fast tier.
  fast?: true
}

// The model names a catalog answers to: each option and the model it resolves to.
export const modelIds = ({ models }: { models: ModelOption[] }) =>
  models.flatMap(model => [
    model.value,
    ...(model.resolvedModel ? [model.resolvedModel] : []),
  ])

// The catalog entry of the model an agent runs: the one it names, by alias or id, or the harness default when it names none.
export const modelOption = ({
  models,
  model,
}: {
  models: ModelOption[]
  model?: string
}) => model && model !== 'default'
  ? models.find(option => option.value === model || option.resolvedModel === model)
  : models.find(option => option.isDefault || option.value === 'default') ?? models[0]

// Whether the model an agent runs has a Fast tier.
const fastModel = ({
  models,
  model,
}: {
  models: ModelOption[]
  model?: string
}) => modelOption({
  models,
  model,
})?.fast === true

// Fast in a Titan's composer reaches an agent only where its model has a Fast tier.
export async function titanFastReaches({
  titanFast,
  models,
  model,
}: {
  titanFast?: boolean
  models(): Promise<ModelOption[]>
  model?: string
}): Promise<boolean> {
  if (!titanFast) {
    return false
  }

  // A catalog that cannot load leaves the agent off Fast; it must not stop the run.
  const offered = await models().catch(() => [])

  return fastModel({
    models: offered,
    model,
  })
}

// Child is what a provider reports of each process it starts: its own child, or the process as Othrys follows it.
export interface Provider<Child extends AgentProcess = ChildProcess> {
  compact?: true
  // The harness takes a context with its inputs and the reminder at the end of a turn.
  asksOthrys?: true
  // KEEP: The provider catalog is independent of folder settings.
  models({
    cwd,
    env,
  }: {
    cwd: string
    env: NodeJS.ProcessEnv
  }): Promise<ModelOption[]>
  defaults({
    cwd,
    env,
    models,
  }: {
    cwd: string
    env: NodeJS.ProcessEnv
    models: ModelOption[]
  }): Promise<ModelOption[]>
  open({
    cwd,
    agent,
    account,
    settings,
    env,
    signal,
    instructions,
    outputSchema,
    capabilities,
    toolScope,
    toolHooks,
    commandAgent,
    allow,
    main,
    spawned,
  }: {
    cwd: string
    instructions?: string
    outputSchema?: Record<string, unknown>
    capabilities?: string[]
    toolScope?: 'routine' | 'titan'
    toolHooks?: ToolHook[]
    commandAgent?: CommandAgent
    main?: MainAnswers
    // Commands the session runs without asking, such as Othrys's own CLI for Titan.
    allow?: string[]
    agent?: AgentRef
    account?: string
    settings: AgentSettings
    env: NodeJS.ProcessEnv
    signal: AbortSignal
    // Each agent process the session starts, so the server can stop one an earlier server left behind.
    spawned?({ child }: { child: Child }): void | Promise<void>
  }): Promise<HostedSession>
}

export interface TranscriptMessage {
  messageId?: string
  id?: string
  block?: number
  internal?: boolean
  // Othrys wrote this input: it carried a worker header, as a worker's start prompt does.
  othrys?: boolean
  at?: string
  text: string
}

export interface TranscriptTrace {
  id?: string
  // Original block positions keep thread entry IDs stable.
  index: number
  kind: 'tool' | 'thinking'
  role: string
  text: string
  call?: string
}

export interface TranscriptCall {
  id: string
  tool: string
  command?: string
  file?: string
  query?: string
  url?: string
  skill?: string
  description?: string
}

export type FoundSettings = Record<string, string | null>

export interface TranscriptRecord {
  inputUuid?: string
  activity?: 'working' | 'finished'
  interrupted?: true
  final?: boolean
  digest?: string
  contextReset?: true
  at?: string
  role: string
  messages: TranscriptMessage[]
  folded?: string
  traces: TranscriptTrace[]
  calls: TranscriptCall[]
  results: string[]
  notes: SourceNote[]
  settings?: FoundSettings
}

export type TranscriptSource = {
  path: string
  offset: number
  openFile?: {
    descriptor: number
    stat: Stats
  }
}

export type TranscriptReader = ({
  record,
  subagent,
}: {
  record: unknown
  subagent?: boolean
  source?: TranscriptSource
}) => TranscriptRecord | undefined
