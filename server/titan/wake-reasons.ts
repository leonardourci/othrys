import { agentActivity } from '#workers/activity.ts'
import { projectedAttention, sessionTask } from '#workers/session-attachments.ts'
import { taskReadiness } from '#tasks/dependencies.ts'
import { mergeApproval } from '#tasks/delivery/merge-questions.ts'
import { clip } from './digest.ts'
import { unwatchedPullRequests } from '#tasks/delivery/following.ts'
import { agentActor, hostedTitan, othrysRunsTitan, reportActor } from './titan.ts'
import { TITAN_CARD } from './identity.ts'
import { OTHRYS_ACTOR, TITAN_ACTOR } from '#core/actors.ts'
import { log } from '#core/diagnostics.ts'
import type { TitanEvent, TitanState } from '#core/model.ts'
import type { Card, PushedEvent } from '#tasks/model.ts'
import {
  canonicalPullRequestUrl,
  cardLanding,
  failedChecks,
  newChangeRequests,
  newlyConflicting,
  pendingChecks,
  ranChecks,
  type Link,
} from '#tasks/delivery/model.ts'
import { rankOf, taskDone } from '#tasks/select.ts'
import { taskMention } from './mentions.ts'
import { doneCheckText } from '#tasks/delivery/done-check.ts'
import { answeredRequestId } from '#workers/steering.ts'

export type WakeKind = 'declared' | 'asked' | 'report' | 'turn ended' | 'checks' | 'comments' | 'conflicts'
  | 'changes requested' | 'merged' | 'closed'
  | 'approved merge is green' | 'quiet' | 'stopped' | 'wait recheck' | 'not confirmed' | 'reminder due' | 'queue released'
  | 'instruction unread' | 'prerequisite' | 'queued' | 'kind' | 'permission' | 'slot free'
  | 'project refresh' | 'no outcome' | 'uncovered' | 'reply' | 'unanswered'

export interface WakeReason {
  kind: WakeKind
  card?: string
  detail?: string
  pullRequestUrl?: string
}

type QuietReason = 'titan action' | 'titan merge' | 'merge requested' | 'settled'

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

export const quote = ({ text }: { text: string }) => `"${clip({
  text,
  size: QUOTE_CHARS,
})}"`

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
  const finished = ranChecks({ checks }) && pendingChecks({ checks }) === 0

  return ready && changed && finished
}

// Backlog cards a free worker could take: no worker yet, not queued behind one, not held, and nothing waiting on the owner.
function readyBacklog({ state }: { state: TitanState }): Card[] {
  return Object.values(state.cards).filter(card => {
    const started = card.agent || card.sessionIds?.length || card.queue

    if (card.hidden || card.id === TITAN_CARD || started) {
      return false
    }

    if (taskDone({ card })) {
      return false
    }

    return taskReadiness({
      state,
      card,
    }).ready
  })
    .sort((
      a,
      b,
    ) => rankOf({ card: a }) - rankOf({ card: b }) || a.id.localeCompare(b.id))
}

function slotFree({ state }: { state: TitanState }): WakeReason[] {
  const ready = readyBacklog({ state })

  if (!ready.length) {
    return []
  }

  const list = ready.map(card => taskMention({
    id: card.id,
    title: card.title,
  })).join(', ')

  return [
    {
      kind: 'slot free',
      detail: `ready in Backlog, in order: ${list}`,
    },
  ]
}

export function mergeApproved({
  state,
  card,
  url,
}: {
  state: TitanState
  card: Card
  url?: string
}): boolean {
  if (agentActivity({
    card,
    cards: state.cards,
    sessions: state.sessions,
  }) === 'working') {
    return false
  }

  if (url !== undefined && mergeApproval({
    state,
    card,
    url,
  })) {
    return true
  }

  const rule = cardLanding({
    card,
    projects: state.projects ?? [],
  })

  return rule?.merge === 'titan'
}

const checksDetail = ({ link }: { link: Link }) =>
  `${link.url} ${failedChecks({ checks: link.checks }) ? 'red' : 'green'} (${link.checks})`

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
  const reasons: WakeReason[] = []
  const othrysMerges = !failed && cardLanding({
    card,
    projects: state.projects ?? [],
  })?.merge === 'auto'

  if (checksSettled({
    before,
    after,
  }) && !othrysMerges) {
    if (!failed && mergeApproved({
      state,
      card,
      url: after.url,
    })) {
      reasons.push({
        kind: 'approved merge is green',
        card: card.id,
        detail: `${after.url} (${after.checks})`,
        pullRequestUrl: after.url,
      })
    } else {
      reasons.push({
        kind: 'checks',
        card: card.id,
        detail: checksDetail({ link: after }),
      })
    }
  } else if (unwatched && failed > failedChecks({ checks: before?.checks })) {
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
      detail: `${comments} new on ${after.url}, and no worker watches it`,
    })
  }

  return reasons
}

// A worker's new question, a working turn it ended without saying why, or a session that ended with its pull request unwatched.
function pushReasons({
  card,
  event,
}: {
  card: Card
  event: PushedEvent
}): WakeReason[] {
  const {
    before,
    attention,
    activity,
  } = event.data
  const open = ({ list }: { list?: Card['attention'] }) => (list ?? []).filter(a => a.blocking && !a.answered)
  const asked = open({ list: before?.attention }).map(a => a.key)
  const pending = new Set(open({ list: card.attention }).map(a => a.key))
  // A push that first reports attention has nothing earlier to compare against.
  const questions = before?.attention
    ? open({ list: attention }).filter(a => !asked.includes(a.key) && pending.has(a.key))
    : []
  const reasons: WakeReason[] = questions.map(a => ({
    kind: 'asked',
    card: card.id,
    detail: `${a.key}: ${quote({ text: a.text ?? a.questions?.map(q => q.question).join(' ') ?? a.kind })}`,
  }))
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

  if (event.type === 'task.session' && event.data.before && !event.data.after && hostedTitan({ state })) {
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
    const {
      task,
      ask,
      text,
    } = event.data

    const card = task ? state.cards[task] : undefined
    const approved = card?.asks?.find(a => a.id === ask || a.id === event.data.answers)
    const approvedUrl = approved?.url ? canonicalPullRequestUrl({
      cards: Object.values(state.cards),
      url: approved.url,
    }) : undefined
    const link = card?.links.find(l => l.url === approvedUrl)

    const runsHere = othrysRunsTitan({ state })

    if (runsHere && card && link && approved?.answered === event.id && mergeApproval({
      state,
      card,
      url: link.url,
    })
      && link.state === 'open' && link.draft === false && ranChecks({ checks: link.checks })
      && !failedChecks({ checks: link.checks }) && !pendingChecks({ checks: link.checks })) {
      return [
        {
          kind: 'approved merge is green',
          card: card.id,
          detail: `${link.url} (${link.checks})`,
          pullRequestUrl: link.url,
        },
      ]
    }

    if (!reportActor({ actor: event.actor }) || !othrysRunsTitan({ state })) {
      return []
    }

    const question = task ? state.cards[task]?.asks?.find(a => a.id === ask)?.question : undefined

    return [
      ask ? {
        kind: 'asked',
        card: task,
        detail: `${ask}: ${quote({ text: question ?? text })}`,
      } : {
        kind: 'report',
        card: task,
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

      const question = code === 'needs-you'
        ? ` Answer with \`othrys answer ${card.id} ${event.id} --text "<answer>"\`.`
        : ''

      if (event.data.checkCopy) {
        return []
      }

      return [
        'needs-you',
        'blocked',
        'done',
      ].includes(code) || (code === 'reply' && answeredRequestId({ text: event.data.text }) !== undefined) ? [
          {
            kind: code === 'reply' ? 'reply' : 'declared',
            card: card.id,
            detail: `${code}: ${text}${question}`,
          },
        ] : []
    }
    case 'task.steering.unanswered':
      return [
        {
          kind: 'unanswered',
          card: card.id,
          detail: `request ${event.data.message} got no reply; ${event.data.detail}`,
        },
      ]
    case 'task.done-checked':
      return [
        {
          kind: 'declared',
          card: card.id,
          detail: `done: ${event.data.text}. Git: ${doneCheckText({ check: event.data })}`,
        },
      ]
    case 'task.permission':
      return event.data.status === 'pending' ? [
        {
          kind: 'permission',
          card: card.id,
          detail: `${event.data.tool} waits for an answer`,
        },
      ] : []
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
      return linkReasons({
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
      return Boolean(event.undoes || event.data.closes?.length)
        || event.data.before?.state !== event.data.after?.state
    case 'task.edited': {
      if (!event.data.attention) {
        return false
      }

      const blocking = ({ attention }: { attention?: Card['attention'] }) => (attention ?? [])
        .filter(item => item.blocking && !item.answered).map(item => item.key)
        .sort()
        .join(',')

      const beforeBlocking = blocking({ attention: event.data.before?.attention })
      const afterBlocking = blocking({ attention: event.data.attention })

      return beforeBlocking !== afterBlocking
    }
    case 'titan.message':
      return Boolean(event.data.answers)
    case 'card.replied':
      return event.data.accepted === true
        || (event.data.state === 'delivered' && Boolean(event.data.answers || event.data.decision))
    case 'task.dependencies':
    case 'task.held':
    case 'task.released':
    case 'task.kind':
    case 'task.report':
    case 'task.report-reviewed':
    case 'task.landing':
    case 'task.project':
    case 'task.asked':
    case 'task.ask.closed':
    case 'task.ask.deferred':
    case 'task.ask.reopened':
    case 'task.permission':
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
  state,
  event,
  reason,
}: {
  state: TitanState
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

  if (reason.kind === 'approved merge is green') {
    const link = event.type === 'card.linked' ? event.data.after : pullRequestForFact({
      state,
      reason,
    })

    if (link?.mergeAttempt && link.state === 'open') {
      return 'merge requested'
    }
  }

  return undefined
}

function triageEvent({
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
      state,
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

export function logQuiet({
  titanId,
  seq,
  reason,
  why,
}: {
  titanId: string
  seq?: number
  reason: WakeReason
  why: QuietReason
}): void {
  log({
    operation: 'wake.triage',
    titanId,
    taskId: reason.card,
    eventSeq: seq,
    name: reason.kind,
    status: why,
  })
}

function pullRequestForFact({
  state,
  reason,
}: {
  state: TitanState
  reason: WakeReason
}): Link | undefined {
  if (!reason.card || !reason.pullRequestUrl) {
    return undefined
  }

  const url = canonicalPullRequestUrl({
    cards: Object.values(state.cards),
    url: reason.pullRequestUrl,
  })

  return state.cards[reason.card]?.links.find(link => link.url === url)
}

export function mergeFactSettled({
  state,
  reason,
}: {
  state: TitanState
  reason: WakeReason
}): boolean {
  if (reason.kind !== 'approved merge is green') {
    return false
  }

  const link = pullRequestForFact({
    state,
    reason,
  })

  if (link?.state !== 'open' || link.draft || link.mergeAttempt) {
    return true
  }

  const { checks } = link

  return !ranChecks({ checks }) || failedChecks({ checks }) > 0 || pendingChecks({ checks }) > 0
}

export function wakeReasons({
  titanId,
  state,
  events,
}: {
  titanId: string
  state: TitanState
  events: TitanEvent[]
}): WakeReason[] {
  const seen = new Set<string>()
  const reasons: WakeReason[] = []

  for (const event of events) {
    const triaged = triageEvent({
      state,
      event,
    })

    for (const quiet of triaged.quiet) {
      logQuiet({
        titanId,
        seq: event.seq,
        reason: quiet,
        why: quiet.why,
      })
    }

    for (const reason of triaged.wake) {
      const line = reasonLine({
        state,
        ...reason,
      })

      if (!seen.has(line)) {
        seen.add(line)
        reasons.push(reason)
      }
    }
  }

  return reasons
}
