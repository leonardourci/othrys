import type { Ask } from './legacy-questions.ts'
import type { SourceObservation } from '#tasks/observations.ts'
import { EVENT_VERSION, type EventBase } from './events.ts'
import type { ViewEvent, SavedView } from '#preferences/model.ts'
import type { TitanProject, TaskCopy } from '#projects/model.ts'
import type { OwnerAsk, AnswerMessage, PushedEvent, ObservedEvent, RepliedEvent, NotedEvent, SavedLabelColor, Card, ReminderRepeat } from '#tasks/model.ts'
import type { LandingRule, LinkedEvent, OutcomeEvent } from '#tasks/delivery/model.ts'
import type { TaskQueue, AgentLaunch, DispatchProposal, AgentConfig, SteeringEvent, SessionEvent, SessionObservedEvent, AgentSession } from '#workers/model.ts'
import type { TitanConfig, TitanMessage, TitanOperation, TitanStatus, ChatEvent } from '#titan/model.ts'
import type { ProjectRefresh } from '#projects/refresh-types.ts'
import type { HelperChange, HelperState } from '#routine-helper/state.ts'
import type { ExternalSourceEvent } from '#task-sources/model.ts'
import type { RecoveryEvent, RecoveryAttempt } from '#diagnostics/recovery-state.ts'

export type Decision = { event: TitanEvent } | {
  skipped: 'unchanged' | 'stale' | 'duplicate'
  observation?: SourceObservation
}

// Where an observation came from. generation and observedAt order observations of
// the same source object so a late, older observation cannot overwrite a newer one.
export interface SourceRef {
  adapter: string
  instanceId?: string
  objectId: string
  generation?: number
  cursor?: string
  observedAt?: string
}

export interface SessionRun {
  session: string
  harness: string
  model?: string
  effort?: string
  account?: string
  transcriptPos?: number
  cost?: number
}

export type TitanChange = EventBase & (
  | {
    type: 'scope.pause'
    data: {
      scope: import('#pauses/model.ts').PauseScope
      pause: import('#pauses/model.ts').Pause | null
      stopped?: {
        task: string
        jobs: string[]
      }[]
    }
  }
  | {
    type: 'task.pause-interrupted'
    data: {
      pause: string
      jobs: string[]
    }
  }
  | {
    type: 'task.pause-resumed'
    data: { pause: string }
  }
  | {
    type: 'titan.task-order-migrated'
    data: {
      ranks: Record<string, number | null>
      before?: Record<string, number | null>
      // When each card was last put in order before this; an undo gives it back as `arrangedAt`.
      arrangedBefore?: Record<string, string>
      arrangedAt?: Record<string, string>
    }
  }
  | {
    type: 'session.observed'
    data: {
      key?: string
      run?: SessionRun
      fields: import('#tasks/model.ts').PushFields & { agent: import('#workers/model.ts').AgentRef }
      before?: import('#tasks/model.ts').PushFields
      source?: SourceRef
      task?: string
    }
  }
  | {
    type: 'task.branch'
    data: {
      repository: string
      branch: string
    }
  }
  | {
    type: 'task.worker-line'
    data: Omit<import('#tasks/model.ts').WorkerLine, 'at'> & {
      checkCopy?: boolean
      refusedLink?: boolean
    }
  }
  | {
    type: 'task.worker-log'
    data: Pick<import('#tasks/model.ts').WorkerLine, 'identity' | 'off' | 'gen' | 'tail'> & {
      lastLineAgain?: Pick<import('#tasks/model.ts').WorkerLine, 'code' | 'text'>
    }
  }
  | {
    type: 'task.worker-alarm'
    data: Omit<import('#tasks/model.ts').WorkerAlarm, 'at'>
  }
  | {
    type: 'task.wait-rechecked'
    data: {
      gen: number
      off: number
      count: number
    }
  }
  | {
    type: 'task.tools-applied'
    data: { revision: string }
  }
  | {
    type: 'task.tools'
    data: {
      before: string[]
      after: string[]
    }
  }
  | {
    type: 'task.wait-resumed'
    data: {
      wait: string
      message: import('#workers/model.ts').SteeringMessage
    }
  }
  | {
    type: 'titan.presented' | 'titan.processed'
    data: { ids: string[] }
  }
  | {
    type: 'titan.wakes-observed'
    data: {
      items: {
        card: string
        episode: string
        reason: import('#titan/wake-reasons.ts').WakeReason
        checkOnce?: boolean
        mainOnly?: boolean
      }[]
      checked: string[]
    }
  }
  | {
    type: 'titan.wakes-migrated'
    data: Record<string, never>
  }
  | {
    type: 'titan.updates-carried'
    data: Record<string, never>
  }
  | {
    type: 'titan.context-delivered'
    data: {
      through: number
      ids: string[]
      failed?: boolean
    }
  }
  | RecoveryEvent
  | {
    type: 'project.refreshed'
    data: ProjectRefresh
  }
  | {
    type: 'task.done-checked'
    data: import('#tasks/model.ts').DoneCheck & { text: string }
  }
  | {
    type: 'task.dependencies'
    data: {
      before: string[]
      after: string[]
    }
  }
  | HelperChange
  | {
    type: 'task.queue'
    data: {
      before: TaskQueue | null
      after: TaskQueue | null
      order?: string[]
      note?: string
    }
  }
  | {
    type: 'titan.review'
    data: {
      block: string
      reminders: string[]
    }
  }
  | {
    type: 'titan.configured'
    nativeInput?: {
      tasks?: string[]
      epoch: string
      id: string
      text: string
      original?: string
    }
    data: TitanConfig
  }
  | {
    type: 'titan.project'
    data: {
      before: TitanProject | null
      after: TitanProject
      sharedWith: {
        id: string
        name: string
        url: string
      }[]
    }
  }
  | {
    type: 'task.project'
    data: {
      before: string | null
      after: string | null
    }
  }
  | import('#tasks/move-state.ts').TitanMoveEvent
  | {
    type: 'task.copy'
    data: {
      before: TaskCopy | null
      after: TaskCopy
    }
  }
  | {
    type: 'task.created'
    data: {
      hold?: string
      unstarted?: string
      ask?: OwnerAsk
      key: string
      title: string
      brief?: string
      // The card's first Intent: what the owner wants from the task and why, written by Titan.
      intent?: string
      parentId?: string
      rank?: number
      folder?: string
      workerLogDir?: string
      project?: string
      base?: string
      kind?: 'build' | 'investigation'
    }
  }
  | {
    type: 'task.held'
    data: { reason: string }
  }
  | {
    type: 'task.released'
    data: {
      hold: string
      answers?: string
      message: AnswerMessage
      direct?: true
    }
  }
  | {
    type: 'task.kind'
    data: {
      before: 'build' | 'investigation'
      after: 'build' | 'investigation'
    }
  }
  | {
    type: 'task.report'
    data: {
      text: string
    }
  }
  | {
    type: 'task.report-reviewed'
    data: {
      report: string
      calls: {
        task: string
        ask: string
      }[]
    }
  }
  | {
    type: 'task.landing'
    data: {
      before: LandingRule | null
      after: LandingRule | null
    }
  }
  | {
    type: 'task.deslop'
    data: {
      before: 'on' | 'off' | null
      after: 'on' | 'off' | null
    }
  }
  | {
    type: 'task.reminder'
    data: {
      before: string | null
      after: string | null
      repeat?: ReminderRepeat
    }
  }
  | {
    type: 'task.reminder-due'
    data: {
      reminder: string
      nextAt?: string | null
      grouped?: boolean
      message: Omit<TitanMessage, 'id' | 'at' | 'actor'>
    }
  }
  | {
    type: 'task.owner-ask'
    data: OwnerAsk
  }
  | {
    type: 'task.brief'
    data: {
      before: string
      after: string
      // Titan's rewrite of the card's Intent when the goal itself changed; older ones stay in the log.
      intent?: string
    }
  }
  | {
    type: 'task.visibility'
    data: {
      before: boolean
      after: boolean
      automatic?: boolean
    }
  }
  | {
    type: 'task.asked'
    data: Omit<Ask, 'at' | 'actor' | 'escalated' | 'answered' | 'answeredAt' | 'fromMessage' | 'choice' | 'closed' | 'mergeHold' | 'reaskedAt' | 'answerRound' | 'deferredUntil' | 'deferredFromMessage'>
  }
  | {
    type: 'task.ask.deferred'
    data: {
      ask: string
      until: string | null
      fromMessage?: AnswerMessage
    }
  }
  | {
    type: 'task.ask.closed'
    data: {
      ask: string
      reason: string
      evidence: string
    }
  }
  | {
    type: 'task.ask.reopened'
    data: {
      ask: string
      answer: string
      reask?: boolean
    }
  }
  | {
    type: 'task.ask.escalated'
    data: {
      options?: Ask['options']
      recommended?: number
      ask: string
      question?: string
      context?: string
    }
  }
  | {
    type: 'task.launched'
    data: AgentLaunch
  }
  | {
    type: 'titan.message'
    data: Omit<TitanMessage, 'id' | 'at' | 'actor'>
  }
  | {
    type: 'titan.status'
    data: TitanStatus
  }
  | {
    // Titan's harness confirmed it took this message.
    type: 'titan.received'
    data: {
      message: string
      // When Titan's harness took it, by its own record.
      at: string
    }
  }
  | {
    type: 'titan.input-stopped'
    data: {
      messages: string[]
      removed?: boolean
    }
  }
  | {
    type: 'message.queue'
    data: import('#messages/queue/state.ts').MessageQueueChange
  }
  | {
    type: 'titan.input'
    data: {
      message: string
      state: 'failed' | 'retrying' | 'quota-waiting' | 'sent'
      error?: string
    }
  }
  | {
    type: 'titan.agent-used'
    data: import('#workers/model.ts').AgentConfig
  }
  | {
    // Othrys handed Titan a turn in a session already configured; its id, <turn>:hosted, marks the turn delivered.
    type: 'titan.delivered'
    data: { session: string }
  }
  | {
    type: 'titan.agent-change'
    data: import('#titan/model.ts').TitanAgentChange
  }
  | {
    type: 'titan.operation'
    data: TitanOperation
  }
  | {
    type: 'titan.dispatch-proposed'
    data: DispatchProposal
  }
  | {
    type: 'titan.dispatch-progress'
    data: {
      token: string
      status: 'applying' | 'failed'
      error?: string
    }
  }
  | {
    type: 'titan.dispatch-resolved'
    data: {
      token: string
      action: 'confirmed' | 'dismissed'
    }
  }
  | {
    type: 'titan.agents'
    data: {
      agents: Record<string, AgentConfig>
      before: Record<string, AgentConfig>
    }
  }
)

export type TitanEvent =
  | import('./transactions.ts').ApplyRecordedEvent
  | import('#agents/compaction/model.ts').CompactionEvent
  | import('#upgrade/model.ts').UpgradeEvent
  | ExternalSourceEvent
  | SteeringEvent
  | PushedEvent
  | ObservedEvent
  | LinkedEvent
  | OutcomeEvent
  | import('#drawings/model.ts').DrawingEvent
  | RepliedEvent
  | NotedEvent
  | ViewEvent
  | SessionEvent
  | SessionObservedEvent
  | TitanChange
  | ChatEvent
  | (EventBase & {
    type: 'task.permission' | 'task.steering.chased' | 'task.steering.unanswered'
    data: Record<string, unknown>
  })

export type EventType = TitanEvent['type']

export const EVENT_TYPES: readonly EventType[] = [
  'titan.task-order-migrated',
  'titan.wakes-migrated',
  'titan.wakes-observed',
  'task.wait-resumed',
  'titan.context-delivered',
  'diagnostic.retry',
  'apply.recorded',
  'session.compaction',
  'othrys.upgrade',
  'task.source.registered',
  'task.source.lavish.published',
  'task.source.started',
  'task.source.result',
  'task.source.alerted',
  'task.source.handled',
  'project.refreshed',
  'task.done-checked',
  'task.steering.queued',
  'task.steering.notified',
  'task.steering.handled',
  'task.steering.stopped',
  'task.steering.recovery',
  'task.edited',
  'card.observed',
  'card.linked',
  'card.outcome',
  'task.drawing',
  'task.drawing-seen',
  'card.replied',
  'card.noted',
  'titan.view',
  'task.session',
  'session.observed',
  'titan.configured',
  'task.created',
  'task.brief',
  'task.owner-ask',
  'task.visibility',
  'task.worker-line',
  'task.worker-log',
  'task.wait-rechecked',
  'task.worker-alarm',
  'task.branch',
  'task.tools',
  'task.tools-applied',
  'task.asked',
  'task.ask.escalated',
  'task.ask.closed',
  'task.ask.deferred',
  'task.ask.reopened',
  'titan.message',
  'titan.status',
  'titan.received',
  'titan.input-stopped',
  'message.queue',
  'titan.input',
  'titan.operation',
  'titan.agent-used',
  'titan.delivered',
  'titan.agent-change',
  'titan.review',
  'titan.helper-started',
  'titan.helper-finished',
  'titan.helper-acknowledged',
  'titan.presented',
  'titan.processed',
  'titan.updates-carried',
  'task.steering.chased',
  'task.steering.unanswered',
  'titan.dispatch-proposed',
  'titan.dispatch-resolved',
  'titan.dispatch-progress',
  'chat.message',
  'titan.agents',
  'task.launched',
  'task.permission',
  'titan.project',
  'task.project',
  'task.reminder',
  'task.reminder-due',
  'task.copy',
  'task.moved-out',
  'task.moved-in',
  'task.queue',
  'task.dependencies',
  'scope.pause',
  'task.pause-interrupted',
  'task.pause-resumed',
  'task.held',
  'task.released',
  'task.kind',
  'task.report',
  'task.report-reviewed',
  'task.landing',
  'task.deslop',
]

export interface TitanState {
  messageQueue?: import('#messages/queue/state.ts').MessageQueueState
  accountLabels?: Record<string, string>
  accountWaits?: Record<string, import('#accounts/quota-state.ts').AccountWait>
  accountTries?: Record<string, import('#accounts/quota-state.ts').AccountTry>
  pauseChanges?: Record<string, string>
  pause?: import('#pauses/model.ts').Pause
  projectPauses?: Record<string, import('#pauses/model.ts').Pause>
  manualTaskOrder?: boolean
  chosenOrder?: Record<string, true>
  rankBaseline?: Record<string, number>
  changedAt?: string
  nativeTimes?: {
    seq: number
    at: string
  }[]
  contextNotes?: import('#titan/context-notes.ts').ContextNote[]
  wakeItemsVersion?: 1
  processedUpdates?: Record<string, true>
  titanHandledSeq?: number
  diagnosticRetries?: Record<string, RecoveryAttempt[]>
  dispatchProposals?: DispatchProposal[]
  labelColors?: SavedLabelColor[]
  projects?: TitanProject[]
  projectsRevision?: number
  config?: TitanConfig
  configured?: boolean
  configRevision?: number
  helper?: HelperState
  titanReview?: {
    at: string
    seq: number
    block: string
    reminders: Record<string, string>
  }
  titanMessages?: TitanMessage[]
  // The page's stand-in for titanMessages: the owner's latest message to Titan.
  titanOwnerMessage?: Pick<TitanMessage, 'id' | 'task' | 'text'>
  titanAgent?: import('#workers/model.ts').AgentConfig
  // Every session Titan has been configured with, oldest first.
  titanSessions?: string[]
  titanAgentChange?: import('#titan/model.ts').TitanAgentChange
  historyMilestones?: import('#chat/history.ts').HistoryMilestone[]
  titanContext?: {
    after: number
    summary: string
    previousSession?: string
  }

  upgrades?: import('#upgrade/model.ts').UpgradeOperation[]
  // seq is the event that set it, so a recap can list what came after Titan went down.
  titanStatus?: TitanStatus & { seq: number }
  // The operation stopping Titan now; everything addressed to Titan waits until it ends. seq is its start.
  titanOperation?: Pick<TitanOperation, 'id' | 'kind'> & {
    since: string
    seq: number
  }
  view?: SavedView
  viewRevision?: number
  v: typeof EVENT_VERSION
  seq: number
  cards: Record<string, Card>
  // Only on the page: hidden tasks without their histories, for the cards and messages that name them.
  references?: Record<string, Card>
  // Cards this Titan handed to another one; the source log keeps their earlier events.
  movedOut?: Record<string, import('#tasks/move-state.ts').MovedOut>
  sessions?: Record<string, AgentSession>
  keys: Record<string, string>
  // event id -> seq, so a retried or respooled event is applied once.
  // ponytail: grows with the log and is rebuilt from the events table on every load; look ids up there if loads slow.
  eventIds: Record<string, number>
  // undone event id -> id of the event that reversed it
  undone: Record<string, string>
}
