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

function liveWorker({
  state,
  card,
}: {
  state: TitanState
  card: Card
}): boolean {
  if (!workerAttached({ card })) {
    return false
  }

  const session = card.sessionIds?.[0]
  const observed = state.sessions?.[session ?? '']
  const observedActivity = observed?.sessionActivity ?? observed?.activity
  const activity = card.sessionActivity ?? observedActivity ?? card.activity

  return activity !== 'ended' && !card.stoppedAt
}

const elapsed = ({
  at,
  now,
}: {
  at?: string
  now: number
}): string => {
  if (!at) {
    return 'age unknown'
  }

  const minutes = Math.max(
    0,
    Math.floor((now - Date.parse(at)) / MINUTE_MS),
  )

  return `${minutes} min old`
}

// Tasks with work under way: a worker, an open pull request or an open question, and not done.
export function inProgress({ state }: { state: TitanState }): Card[] {
  return Object.values(state.cards).filter(card => card.id !== TITAN_CARD && liveTask({ card })
    && !taskDone({ card })
    && (workerAttached({ card }) || openPullRequest({ card }) || openAsks({ card }).length > 0))
}

// One digest of the given tasks. `facts` leaves out ages that grow on their own, so it changes only when the work does.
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
  const lines = ['Heartbeat digest of the tasks in progress:']
  const facts: string[] = []

  for (const card of cards) {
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
    const activity = liveWorker({
      state,
      card,
    }) ? card.sessionActivity ?? card.activity ?? 'unknown' : 'none live'
    const status = cardStatus({
      card,
      cards: state.cards,
      sessions: state.sessions,
    })
    const summary = `- ${ref} status: ${status.text}; worker: ${activity}`
    lines.push(`${summary}, quiet ${elapsed({
      at: new Date(seen).toISOString(),
      now,
    })}`)
    facts.push(summary)

    if (latest) {
      lines.push(`  Latest worker line: ${latest.text} (${elapsed({
        at: latest.at,
        now,
      })})`)
      facts.push(`${card.id} latest: ${latest.text} ${latest.at}`)
    }

    for (const item of taskReadiness({
      state,
      card,
    }).unmet) {
      const line = `  Prerequisite: waiting for ${item.title} (${item.id}): ${item.reason}`
      lines.push(line)
      facts.push(line)
    }

    for (const link of card.links.filter(link => link.kind === 'github_pr')) {
      const line = `  PR: ${link.url} ${link.state ?? 'unknown'}${link.draft ? ' draft' : ''}; checks: ${link.checks ?? 'unknown'}`
      lines.push(line)
      facts.push(line)
    }

    for (const ask of openAsks({ card })) {
      const at = ask.reaskedAt ?? ask.escalated?.at ?? ask.at
      const question = `  Question ${ask.id} to ${ask.audience}: ${askWording({ ask }).question}`
      lines.push(`${question} (${elapsed({
        at,
        now,
      })})`)
      facts.push(`${question} ${at}`)
    }
  }

  return {
    block: lines.join('\n'),
    facts: facts.join('\n'),
  }
}
