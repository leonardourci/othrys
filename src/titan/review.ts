import { taskReadiness } from '#tasks/dependencies.ts'
import { askWording, openAsks } from '#tasks/ask-state.ts'
import { TITAN_CARD } from './identity.ts'
import type { TitanState } from '#app/model.ts'
import type { Card } from '#tasks/model.ts'
import { liveTask, taskDone } from '#tasks/select.ts'
import { cardSessionId } from '#workers/session-attachments.ts'
import { taskMention } from './mentions.ts'
import { cardStatus, currentState } from '#tasks/card-status.ts'

export const MINUTE_MS = 60_000

const workerAttached = ({ card }: { card: Card }) =>
  Boolean(card.agent || card.sessionIds?.length)

const openPullRequest = ({ card }: { card: Card }) =>
  card.links.some(link => link.kind === 'github_pr' && link.state === 'open')

function workerActivity({
  state,
  card,
}: {
  state: TitanState
  card: Card
}): string {
  if (!workerAttached({ card }) || card.stoppedAt) {
    return 'none live'
  }

  const session = cardSessionId({ card })
  const observed = state.sessions?.[session ?? '']
  const observedActivity = observed?.sessionActivity ?? observed?.activity
  const activity = card.sessionActivity ?? observedActivity ?? card.activity

  return activity === 'ended' ? 'none live' : activity ?? 'unknown'
}

const elapsed = ({
  at,
  now,
}: {
  at?: string
  now: number
}): string => {
  const timestamp = at ? Date.parse(at) : NaN

  if (!Number.isFinite(timestamp)) {
    return 'age unknown'
  }

  const minutes = Math.max(
    0,
    Math.floor((now - timestamp) / MINUTE_MS),
  )

  return `${minutes} min old`
}

export function inProgress({ state }: { state: TitanState }): Card[] {
  return Object.values(state.cards).filter(card => card.id !== TITAN_CARD && liveTask({ card })
    && !taskDone({ card })
    && (workerAttached({ card }) || openPullRequest({ card }) || openAsks({ card }).length > 0))
}

export function heartbeatDigest({
  state,
  cards,
  now,
  workerSeenAt = {},
}: {
  state: TitanState
  cards: Card[]
  now: number
  workerSeenAt?: Record<string, number>
}) {
  const taskLines = new Map<string, string[]>()
  const comparisonLines: string[] = []

  for (const card of cards) {
    const lines: string[] = []
    taskLines.set(
      card.id,
      lines,
    )
    const ref = taskMention({
      id: card.id,
      title: card.title,
    })
    const session = cardSessionId({ card }) ?? ''
    const latest = currentState({
      card,
      workerOnly: true,
    })
    const workerTimes = [
      state.sessions?.[session]?.lastSeen,
      latest?.at,
      card.workingSince,
    ]
      .flatMap(at => at ? [Date.parse(at)] : [])
      .filter(Number.isFinite)
    const observed = workerSeenAt[session] ?? 0

    if (observed > 0) {
      workerTimes.push(observed)
    }

    const seen = workerTimes.length ? Math.max(...workerTimes) : Date.parse(card.updatedAt)
    const activity = workerActivity({
      state,
      card,
    })
    const status = cardStatus({
      card,
      cards: state.cards,
      sessions: state.sessions,
    })
    const summary = `- ${ref} status: ${status.text}; worker: ${activity}`
    lines.push(`${summary}, quiet ${elapsed({
      at: Number.isFinite(seen) ? new Date(seen).toISOString() : undefined,
      now,
    })}`)
    comparisonLines.push(summary)

    const workerReport = card.workerLog?.status

    if (workerReport) {
      const line = `  Worker report: ${workerReport.code}: ${workerReport.text}`
      lines.push(line)
      comparisonLines.push(line)
    }

    if (latest) {
      lines.push(`  Latest worker line: ${latest.text} (${elapsed({
        at: latest.at,
        now,
      })})`)
      comparisonLines.push(`${card.id} latest: ${latest.text} ${latest.at}`)
    }

    for (const item of taskReadiness({
      state,
      card,
    }).unmet) {
      const line = `  Prerequisite: waiting for ${item.title} (${item.id}): ${item.reason}`
      lines.push(line)
      comparisonLines.push(line)
    }

    for (const link of card.links.filter(link => link.kind === 'github_pr')) {
      const line = `  PR: ${link.url} ${link.state ?? 'unknown'}${link.draft ? ' draft' : ''}; checks: ${link.checks ?? 'unknown'}`
      lines.push(line)
      comparisonLines.push(line)
    }

    for (const ask of openAsks({ card })) {
      const askedAt = ask.reaskedAt ?? ask.at
      const escalatedAt = ask.escalated?.at ?? ask.at
      const at = Date.parse(askedAt) >= Date.parse(escalatedAt) ? askedAt : escalatedAt
      const question = `  Question ${ask.id} to ${ask.audience}: ${askWording({ ask }).question}`
      lines.push(`${question} (${elapsed({
        at,
        now,
      })})`)
      comparisonLines.push(`${question} ${at}`)
    }
  }

  // A kept copy belongs to a finished task, so it is listed here without changing when the heartbeat fires.
  const keptCopies = Object.values(state.cards).flatMap(card => card.copy?.state === 'flagged'
    ? [
      `- ${taskMention({
        id: card.id,
        title: card.title,
      })} ${card.copy.path}: ${card.copy.reason ?? 'kept'}`,
    ]
    : [])
  const keptBlock = keptCopies.length ? [
    'Copies kept because they hold uncommitted or unlanded work:',
    ...keptCopies,
  ] : []

  return {
    block: ({ tasks }: { tasks: string[] }) => [
      'Heartbeat digest of the tasks in progress:',
      ...tasks.flatMap(task => taskLines.get(task) ?? []),
      ...keptBlock,
    ].join('\n'),
    facts: JSON.stringify(comparisonLines),
  }
}
