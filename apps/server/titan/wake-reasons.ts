import { endsReplacedSession, projectedAttention, sessionTask } from '#workers/session-attachments.ts'
import { taskReadiness } from '#tasks/dependencies.ts'
import { clip } from '#oracle/text.ts'
import { unwatchedPullRequests } from '#tasks/delivery/following.ts'
import { agentActor, hostedTitan, othrysRunsTitan, reportActor } from './titan.ts'
import { TITAN_CARD } from './identity.ts'
import { OTHRYS_ACTOR, TITAN_ACTOR } from './actors.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import type { Card, PushedEvent } from '#tasks/model.ts'
import {
  cardLanding,
  checksCancelled,
  failedChecks,
  newChangeRequests,
  newlyConflicting,
  pendingChecks,
  ranChecks,
  type Link,
} from '#tasks/delivery/model.ts'
import { taskDone } from '#tasks/select.ts'
import { taskMention } from '#chat/mentions.ts'
import { ownerWords } from '#chat/owner-words.ts'
import { doneCheckText } from '#tasks/delivery/done-check-text.ts'

export type WakeKind = 'declared' | 'report' | 'turn ended' | 'checks' | 'comments' | 'conflicts'
  | 'changes requested' | 'merged' | 'closed'
  | 'quiet' | 'stopped' | 'wait recheck' | 'not confirmed' | 'reminder due' | 'queue released'
  | 'instruction unread' | 'prerequisite' | 'queued' | 'kind' | 'slot free'
  | 'project refresh' | 'no outcome' | 'uncovered' | 'reply' | 'owner wait' | 'started' | 'schedule'

export interface WakeReason {
  kind: WakeKind
  card?: string
  detail?: string
  pullRequestUrl?: string
}

export type QuietReason = 'titan action' | 'titan merge'

const QUOTE_CHARS = 200

// One line: "- [@Title](othrys-task:id) kind: detail", the task left out when the fact names none.
export function reasonLine({
  state,
  card,
  kind,
  detail,
}: WakeReason & { state: TitanState }): string {
  const task = card ? state.cards[card] : undefined
  const ref = task ? `${taskMention({
    id: task.id,
    title: task.title,
  })} ` : ''

  return `- ${ref}${kind}${detail ? `: ${detail}` : ''}`
}

// Every check on an open, ready pull request has finished, and the result or the readiness is new.
function checksSettled({
  before,
  after,
}: {
  before: Link | null
  after: Link
}): boolean {
  const ready = after.state === 'open' && !after.draft
  const changed = after.checks !== before?.checks || Boolean(before?.draft) || before?.state !== 'open'

  const { checks } = after
  const ended = ranChecks({ checks }) && pendingChecks({ checks }) === 0
  const finished = ended && !checksCancelled({ checks })

  return ready && changed && finished
}

function readyBacklog({ state }: { state: TitanState }): Card[] {
  return Object.values(state.cards).filter(card => {
    const started = card.agent || card.sessionIds?.length || card.queue

    if (card.hidden || card.id === TITAN_CARD || started) {
      return false
    }

    if (taskDone({ card }) || unwatchedPullRequests({ card }).length) {
      return false
    }

    return taskReadiness({
      state,
      card,
    }).ready
  })
}

function slotFree({ state }: { state: TitanState }): WakeReason[] {
  const ready = readyBacklog({ state })

  if (!ready.length) {
    return []
  }

  return [
    {
      kind: 'slot free',
      detail: ready.length === 1 ? '1 card is ready in Backlog' : `${ready.length} cards are ready in Backlog`,
    },
  ]
}

const checksWord = ({ checks }: { checks?: string }) => {
  if (failedChecks({ checks })) {
    return 'red'
  }

  return checksCancelled({ checks }) ? 'cancelled' : 'green'
}

const checksDetail = ({ link }: { link: Link }) =>
  `${link.url} ${checksWord({ checks: link.checks })} (${link.checks})`

function linkReasons({
  state,
  card,
  before,
  after,
}: {
  state: TitanState
  card: Card
  before: Link | null
  after: Link | null
}): WakeReason[] {
  if (after?.kind !== 'github_pr') {
    return []
  }

  if (after.state === 'merged') {
    if (before?.state === 'merged') {
      return []
    }

    const mergedAt = after.mergeProof?.mergedAt
    const linkedAt = after.linkedAt
    const mergedAfterLink = mergedAt !== undefined && linkedAt !== undefined
      && Date.parse(mergedAt) > Date.parse(linkedAt)
    const wasOpen = before?.state === 'open'

    return wasOpen || mergedAfterLink ? [
      {
        kind: 'merged',
        card: card.id,
        detail: after.url,
      },
    ] : []
  }

  if (after.state === 'closed') {
    return before?.state === 'closed' ? [] : [
      {
        kind: 'closed',
        card: card.id,
        detail: `${after.url} without merging`,
      },
    ]
  }

  const unwatched = unwatchedPullRequests({ card }).length > 0
  const failed = failedChecks({ checks: after.checks })
  const failedMore = failed > failedChecks({ checks: before?.checks })
  const { cancelledRun } = after
  const runCancelled = cancelledRun !== undefined && cancelledRun !== before?.cancelledRun
  const reasons: WakeReason[] = []
  const othrysMerges = !failed && cardLanding({
    card,
    projects: state.projects ?? [],
  })?.merge === 'auto'

  if (checksSettled({
    before,
    after,
  }) && !othrysMerges) {
    reasons.push({
      kind: 'checks',
      card: card.id,
      detail: checksDetail({ link: after }),
    })
  } else if (unwatched && (failedMore || runCancelled)) {
    reasons.push({
      kind: 'checks',
      card: card.id,
      detail: `${checksDetail({ link: after })}, and no worker watches it`,
    })
  }

  if (unwatched && newlyConflicting({
    before,
    after,
  })) {
    reasons.push({
      kind: 'conflicts',
      card: card.id,
      detail: `${after.url} conflicts with its base branch, and no worker watches it`,
    })
  }

  const requested = newChangeRequests({
    before,
    after,
  })

  if (unwatched && requested.length) {
    reasons.push({
      kind: 'changes requested',
      card: card.id,
      detail: `by ${requested.join(', ')} on ${after.url}, and no worker watches it`,
    })
  }

  const comments = before?.comments === undefined ? 0 : (after.comments ?? 0) - before.comments

  if (unwatched && comments > 0) {
    reasons.push({
      kind: 'comments',
      card: card.id,
      detail: `${comments} new on ${after.url} (${after.comments} total), and no worker watches it`,
    })
  }

  return reasons
}

function pushReasons({
  card,
  event,
}: {
  card: Card
  event: PushedEvent
}): WakeReason[] {
  const { activity } = event.data
  const reasons: WakeReason[] = []
  const unwatched = unwatchedPullRequests({ card })

  if (activity === 'ended' && unwatched.length) {
    reasons.push({
      kind: 'turn ended',
      card: card.id,
      detail: `the worker's session ended, and no worker watches ${unwatched.map(l => l.url).join(', ')}`,
    })
  }

  return reasons
}

function ordinaryReasons({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): WakeReason[] {
  if (event.actor.startsWith('helper:')) {
    return []
  }

  const workerLeft = event.type === 'task.session' && event.data.before && !event.data.after

  if (workerLeft && !endsReplacedSession({ event }) && hostedTitan({ state })) {
    return slotFree({ state })
  }

  const landed = event.type === 'task.copy' ? event.data.after.merged : undefined

  if (event.type === 'task.copy' && landed && landed.commit !== event.data.before?.merged?.commit) {
    return [
      {
        kind: 'merged',
        card: event.cardId,
        detail: `${event.data.after.branch} landed on ${landed.into} at ${landed.commit.slice(
          0,
          12,
        )}`,
      },
    ]
  }

  if (event.type === 'titan.message') {
    const report = reportActor({ actor: event.actor }) || !!event.data.quotaAccount

    if (!report || !othrysRunsTitan({ state })) {
      return []
    }

    return [
      {
        kind: 'report',
        card: event.data.task,
        detail: `from ${event.actor}, in the since-last-turn report lines`,
      },
    ]
  }

  const card = state.cards[event.cardId]

  if (event.type === 'task.source.alerted' && card && othrysRunsTitan({ state })) {
    return [
      {
        kind: 'not confirmed',
        card: card.id,
        detail: event.data.detail,
      },
    ]
  }

  if (event.cardId === TITAN_CARD || !card || !hostedTitan({ state })) {
    return []
  }

  switch (event.type) {
    case 'task.session':
      return event.data.started && !event.data.replaces && event.data.after === card.id ? [
        {
          kind: 'started',
          card: card.id,
          detail: `${event.data.started.agent.account ?? event.data.started.agent.provider} · worker session ${event.data.session} · ${event.at}`,
        },
      ] : []
    case 'task.launched':
      return event.data.via === 'command' ? [
        {
          kind: 'started',
          card: card.id,
          detail: `worker launched through its command · ${event.at}`,
        },
      ] : []
    case 'project.refreshed': {
      const needsAttention = event.data.state === 'needs-attention' || event.data.state === 'unknown'

      if (taskDone({ card }) || !needsAttention) {
        return []
      }

      return [
        {
          kind: 'project refresh',
          card: card.id,
          detail: `${event.data.path}: ${event.data.reason}. The pull request remains confirmed merged.`,
        },
      ]
    }
    case 'task.worker-line': {
      const {
        code,
        text,
      } = event.data

      if (event.data.checkCopy) {
        return []
      }

      return [
        'needs-you',
        'blocked',
        'done',
        'reply',
      ].includes(code) ? [
          {
            kind: code === 'reply' ? 'reply' : 'declared',
            card: card.id,
            detail: `${code}: ${text}`,
          },
        ] : []
    }
    case 'card.replied':
      return event.data.answersTitan && event.data.text ? [
        {
          kind: 'reply',
          card: card.id,
          detail: `the owner answered you on the drawing, the worker has it too: ${clip({
            text: ownerWords({ text: event.data.text }),
            size: QUOTE_CHARS,
          })}`,
        },
      ] : []
    case 'task.done-checked':
      return [
        {
          kind: 'declared',
          card: card.id,
          detail: `done: ${event.data.text}. Git: ${doneCheckText({ check: event.data })}`,
        },
      ]
    case 'task.reminder-due':
      return event.data.grouped ? [] : [
        {
          kind: 'reminder due',
          card: card.id,
          detail: clip({
            text: event.data.reminder,
            size: QUOTE_CHARS,
          }),
        },
      ]
    case 'task.queue':
      return [
        event.data.after ? {
          kind: 'queued',
          card: card.id,
          detail: `behind ${event.data.after.session}`,
        } : {
          kind: 'queue released',
          card: card.id,
        },
      ]
    case 'task.kind':
      return [
        {
          kind: 'kind',
          card: card.id,
          detail: `${event.data.before} to ${event.data.after}`,
        },
      ]
    case 'card.linked':
      return card.hidden || taskDone({ card }) ? [] : linkReasons({
        state,
        card,
        before: event.data.before,
        after: event.data.after,
      })
    case 'task.edited':
      return agentActor({ actor: event.actor }) ? pushReasons({
        card,
        event,
      }) : []
    default:
      return []
  }
}

function changesReadiness({
  event,
}: {
  event: TitanEvent
}): boolean {
  switch (event.type) {
    case 'task.worker-line':
      return event.data.code === 'done'
    case 'card.linked':
      return Boolean(event.data.before) !== Boolean(event.data.after)
        || event.data.before?.state !== event.data.after?.state
    case 'card.outcome':
      return Boolean(event.undoes)
        || event.data.before?.state !== event.data.after?.state
    case 'task.dependencies':
    case 'task.held':
    case 'task.released':
    case 'task.kind':
    case 'task.report':
    case 'task.report-reviewed':
    case 'task.landing':
    case 'task.project':
      return true
    default:
      return false
  }
}

function allReasons({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): WakeReason[] {
  if (event.type === 'titan.wakes-observed') {
    return event.data.items.map(item => item.reason)
  }

  if (event.type === 'session.observed') {
    if (!('fields' in event.data)) {
      return []
    }

    const card = sessionTask({
      state,
      agent: event.data.fields.agent,
    })

    if (!card || card.id !== event.cardId) {
      return []
    }

    return allReasons({
      state,
      event: {
        ...event,
        type: 'task.edited',
        data: {
          ...event.data.fields,
          key: card.key,
          attention: event.data.fields.attention && projectedAttention({
            agent: event.data.fields.agent,
            attention: event.data.fields.attention,
          }),
          before: event.data.before,
        },
      },
    })
  }

  if (event.type === 'task.steering.recovery' && event.data.recovery.result === 'exhausted') {
    const card = state.cards[event.cardId]
    const message = card?.steering?.find(message => message.id === event.data.message)

    if (!message || message.ack || card?.hidden) {
      return []
    }

    return [
      {
        kind: 'instruction unread',
        card: event.cardId,
        detail: `instruction ${message.id} remains unread: ${event.data.recovery.detail}. Read it in tasks/${event.cardId}/task.log; review the worker route or hold before resuming`,
      },
    ]
  }

  const reasons = ordinaryReasons({
    state,
    event,
  })

  if (!hostedTitan({ state }) || !changesReadiness({
    event,
  })) {
    return reasons
  }

  const affected = event.type === 'titan.message' ? event.data.task : event.cardId

  if (!affected) {
    return reasons
  }

  const dependsOnChange = ({
    card,
    visited,
  }: {
    card: Card
    visited: Set<string>
  }): boolean => {
    if (visited.has(card.id)) {
      return false
    }

    visited.add(card.id)

    return (card.prerequisites ?? []).some(id => id === affected
      || Boolean(state.cards[id] && dependsOnChange({
        card: state.cards[id],
        visited,
      })))
  }

  for (const card of Object.values(state.cards)) {
    const changedOwnReadiness = card.id === affected
      && (event.type === 'task.dependencies' || Boolean(card.prerequisites?.length))

    if (card.hidden || (!changedOwnReadiness && !dependsOnChange({
      card,
      visited: new Set(),
    }))) {
      continue
    }

    const readiness = taskReadiness({
      state,
      card,
    })
    const assigned = Boolean(card.sessionIds?.length || card.agent)
    let detail = 'prerequisites cleared; ready for dispatch'

    if (!readiness.ready) {
      detail = readiness.reasons.join('; ')

      if (assigned && card.workerLog?.status?.code !== 'done') {
        detail += '; worker already assigned, Titan must review'
      }
    } else if (assigned || card.workerLog?.status?.code === 'done') {
      continue
    }

    reasons.push({
      kind: 'prerequisite',
      card: card.id,
      detail,
    })
  }

  return reasons
}

function quietBecause({
  event,
  reason,
}: {
  event: TitanEvent
  reason: WakeReason
}): QuietReason | undefined {
  if (reason.kind === 'merged' && event.type === 'card.linked') {
    const attempt = event.data.before?.mergeAttempt
    const mergedHead = event.data.after?.mergeProof?.head
    const confirmedTitanAttempt = (attempt?.by === TITAN_ACTOR || attempt?.by === OTHRYS_ACTOR)
      && (!mergedHead || attempt.head === mergedHead)

    return confirmedTitanAttempt ? 'titan merge' : undefined
  }

  const changedCard = event.type === 'titan.message' ? event.data.task : event.cardId

  if (event.actor === TITAN_ACTOR && reason.card !== undefined && reason.card === changedCard) {
    return 'titan action'
  }

  return undefined
}

export function triageEvent({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): {
  wake: WakeReason[]
  quiet: (WakeReason & { why: QuietReason })[]
} {
  const wake: WakeReason[] = []
  const quiet: (WakeReason & { why: QuietReason })[] = []

  for (const reason of allReasons({
    state,
    event,
  })) {
    const why = quietBecause({
      event,
      reason,
    })

    if (why) {
      quiet.push({
        ...reason,
        why,
      })
    } else {
      wake.push(reason)
    }
  }

  return {
    wake,
    quiet,
  }
}

export const eventReasons = ({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): WakeReason[] => triageEvent({
  state,
  event,
}).wake
