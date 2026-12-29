import type { Harness } from '#agents/providers.ts'
import type { Card } from '#tasks/model.ts'
import type { AgentConfig, AgentSettings, AgentRef } from '#workers/model.ts'
import type { AgentUsage, UsageReading, ModelOption, HostedSession } from '#agents/provider.ts'
import type { DispatchChoice } from '#accounts/dispatch.ts'
import type { TitanState } from '#store/model.ts'
import { inbox } from '#messages/update-queue.ts'
import type { TitanQueue } from '#titan/wakes.ts'
import type { CurrentAction } from '#chat/calls.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import { liveReplies } from '#agents/streaming.ts'
import type { HeldSummary } from '#runner/frames.ts'
import type { RuntimeHealth } from '#diagnostics/health.ts'
import type { TaskSessionOwner } from '#workers/task-runtime.ts'

export type UsageInputs = {
  spend?: Record<string, import('#accounts/task-spend.ts').TaskSpend>
  readings?: Record<string, UsageReading>
}

export interface Host {
  pause({
    scope,
    resume,
    meta,
    ask,
    message,
    sourceTitan,
    input,
    ifPaused,
  }: {
    scope: import('#pauses/model.ts').PauseScope
    resume: boolean
    meta: import('#cli/command-meta.ts').Meta
    ask?: string
    message?: string
    sourceTitan?: string
    input?: string
    ifPaused?: string
  }): Promise<Record<string, unknown>>
  settingsChanged(): void
  diagnostics(): Pick<RuntimeHealth, 'sessions' | 'helper'>
  titanId: string
  // The reopen failure, when the grant could not reach its agent now.
  toolsChanged({ task }: { task: string }): Error | undefined
  catalogCommands({
    card,
    provider,
  }: {
    card: Card
    provider?: string
  }): Promise<{
    command: string
    description: string
    source: string
    kind: 'command'
    unavailable?: string
  }[]>
  models({
    harness,
    account,
    refresh,
  }: {
    harness: Harness
    account?: string
    refresh?: boolean
  }): Promise<ModelOption[]>
  titan({
    text,
    actor,
    id,
  }: {
    text: string
    original?: string
    actor: string
    id: string
    release?: boolean
    selected?: AgentConfig
    // The owner's messages the text lists, which Titan takes with this input.
    carried?: string[]
    resumeSummary?: string
    wake?: boolean
  }): Promise<Record<string, unknown>>
  stop({
    actor,
    card,
    cancel }
  ?: {
    actor?: string
    card?: string
    // One message the queued messages list for Titan, cancelled as Stop cancels them all.
    cancel?: string
  }): Promise<Record<string, unknown>>
  // Asks for an upgrade as /upgrade does and answers with the one to watch; now restarts a built one at once.
  upgrade({
    id,
    now,
  }: {
    id: string
    now?: boolean
  }): Promise<{ operation: import('#upgrade/model.ts').UpgradeOperation }>
  compact({
    card,
  }: {
    card: string
  }): Promise<Record<string, unknown>>
  usage({
    card,
    spend,
    readings }
  ?: { card?: string } & UsageInputs): Promise<AgentUsage | { usage: string }>
  refreshUsage({
    card,
    force,
  }: {
    card?: string
    force?: boolean
  }): Promise<{ refreshed: string }>
  usageViews({
    spend,
    readings,
  }: UsageInputs): Record<string, AgentUsage>
  start({
    task,
    prompt,
    folder,
    settings,
    id,
    actor,
    reason,
    replacement,
    inputId,
    dispatch,
    tools,
  }: {
    task: string
    prompt: string
    folder?: string
    dispatch?: DispatchChoice
    tools?: string[]
    replacement?: string
    inputId?: string
    settings: AgentSettings
    id: string
    actor: string
    reason?: string
  }): Promise<Record<string, unknown>>
  continue({
    task,
    id,
    actor,
    reason,
    check,
  }: {
    task: string
    id: string
    actor: string
    reason?: string
    check?: boolean
  }): Promise<Record<string, unknown>>
  send({
    card,
    text,
    actor,
  }: {
    card: string
    text: string
    actor: string
    steering?: string
    attempt?: string
    direct?: boolean
    inputId?: string
    unlessInterrupted?: boolean
  }): Promise<{
    deferred?: boolean
    queued?: boolean
    // A direct input waiting for the provider to confirm it.
    pending?: boolean
  } | void>
  set({
    card,
    setting,
    value,
    actor,
  }: {
    card: string
    setting: string
    value: string
    actor: string
  }): Promise<void>
  reconcile({ state }: { state: TitanState }): Promise<void>
  release({
    task,
    permanent,
  }: {
    task: string
    permanent?: boolean
  }): Promise<Record<string, unknown>>
  wake(): void
  // The changes waiting for Titan's next check turn and the ones its running turn is reading.
  queue(): TitanQueue
  // Recovers hosted sessions and resumes a cut Titan turn once.
  recover(): Promise<void>
  // A reply that never showed up in its session after its resends; Titan hears of it once.
  unconfirmed({
    card,
    reply,
    text,
  }: {
    card: string
    reply: string
    text: string
  }): void
  action({
    card,
    action,
  }: {
    card: Card
    action: CurrentAction | null
  }): CurrentAction | null
  thread({
    card,
    page,
  }: {
    card: Card
    page: ThreadPage
  }): ThreadPage
  stopTools(): Promise<void>
  close(): Promise<void>
}

export interface Live {
  owner?: TaskSessionOwner
  assignment?: Card & { agent: AgentRef }
  consumed?: Promise<void>
  input: ReturnType<typeof inbox>
  replies: ReturnType<typeof liveReplies>
  held?: HeldSummary
  caughtUp?: PromiseWithResolvers<void>
  // The provider may still be loading when the first message arrives.
  session?: HostedSession
  opening?: AbortController
  activity: string
  steering: Set<string>
  // Steering inputs sent with their words, by input id; the agent taking one marks those messages read.
  delivered: Map<string, string[]>
  // Titan inputs that list the owner's messages, by input id; Titan taking one receives those messages.
  carried: Map<string, string[]>
  untaken: Set<string>
  // Direct inputs whose reply waits for the provider's confirmation, by input id, and whether the agent took them.
  pendingDirect: Map<string, {
    card: string
    taken: boolean
  }>
  task: string
  generation?: number
  replaced?: boolean
  // When its latest message went in, so a turn that has not written yet is not read as quiet.
  sentAt?: number
  // When the agent last reported anything.
  heardAt?: number
  // A setting this process could not take: it is replaced once its turn is over.
  stale?: boolean
  refused?: boolean
  toolResume?: string
  toolsRevision?: string
  // The owner stopped the running turn, so a new message waits for it to end.
  stopping?: boolean
  turnHasOwnerInput?: boolean
  idle?: ReturnType<typeof setTimeout>
  // The thinking steps running now, by id, with when each started.
  thinking: Map<string, number>
  // The tool calls running now, by id, with when each started.
  tools: Map<string, number>
  toolNames: Map<string, string>
}
