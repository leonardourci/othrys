import type { TitanState } from '#core/model.ts'
import type { Card } from '#tasks/model.ts'
import { cardStatus } from '#tasks/card-status.ts'
import { completedOutcome } from '#tasks/delivery/model.ts'

const TASK_JSON_VERSION = 1
export const TASK_JSON = 'task.json'

const TASK_LOG = 'task.log'

// One word for a card: done, needs-you, blocked, waiting or working; none until a worker has been started.
function statusWord({
  state,
  card,
}: {
  state: TitanState
  card: Card
}): string | undefined {
  const status = cardStatus({
    card,
    cards: state.cards,
    sessions: state.sessions,
  })

  if (status.kind === 'done') {
    return 'done'
  }

  if (status.kind === 'needs-you') {
    return 'needs-you'
  }

  if (status.kind === 'not-started') {
    return undefined
  }

  if (status.kind !== 'working') {
    const parked = card.queue || card.hold || card.wait
    const code = card.workerLog?.latest.code

    if (code === 'blocked') {
      return 'blocked'
    }

    if (code === 'waiting' || parked) {
      return 'waiting'
    }
  }

  return 'working'
}

// What the card shows and agents need, without anything that changes on every log line.
export function taskJsonText({
  state,
  card,
  titan,
}: {
  state: TitanState
  card: Card
  titan: string
}): string {
  const session = state.sessions?.[card.sessionIds?.[0] ?? '']
  const document = {
    v: TASK_JSON_VERSION,
    id: card.id,
    title: card.title,
    goal: card.brief ?? null,
    project: card.project ?? null,
    titan,
    parent: card.parentId ?? null,
    rank: card.rank ?? null,
    status: statusWord({
      state,
      card,
    }) ?? null,
    outcome: completedOutcome({ outcome: card.outcome }) ? {
      state: card.outcome!.state,
      ...card.outcome!.note ? { note: card.outcome!.note } : {},
      at: card.doneAt ?? null,
    } : null,
    dispatch: card.agent ? {
      harness: card.agent.provider,
      model: session?.settings?.model ?? null,
      account: card.agent.account ?? null,
      sessions: card.sessionIds ?? [],
    } : null,
    copy: card.copy && card.copy.state !== 'removed' ? {
      path: card.copy.path,
      branch: card.copy.branch ?? null,
    } : null,
    links: card.links.map(link => ({
      url: link.url,
      kind: link.kind,
      title: link.title ?? null,
      state: link.state ?? null,
    })),
    tags: card.tags,
    log: TASK_LOG,
    createdAt: card.createdAt ?? null,
  }

  return `${JSON.stringify(
    document,
    null,
    2,
  )}\n`
}
