import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { cardStatus } from '#tasks/card-status.ts'
import { completedOutcome } from '#tasks/delivery/model.ts'
import { liveTask } from '#tasks/select.ts'

const TASK_JSON_VERSION = 1
export const TASK_JSON = 'task.json'

const TASK_LOG = 'task.log'

export const TASK_JSON_STATUSES = [
  'working',
  'waiting',
  'needs-you',
  'blocked',
  'finished',
  'stopped',
  'idle',
  'done',
] as const

type TaskJsonStatus = (typeof TASK_JSON_STATUSES)[number]

// ponytail: finished, stopped and idle are only read so far, so the version before this one can still read what this one writes; write them once every home runs a version that knows them.
type WrittenStatus = Exclude<TaskJsonStatus, 'finished' | 'stopped' | 'idle'>

function statusWord({
  state,
  card,
}: {
  state: TitanState
  card: Card
}): WrittenStatus | null {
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
    return null
  }

  if (status.kind === 'working') {
    return 'working'
  }

  return status.kind === 'blocked' ? 'blocked' : 'waiting'
}

function completedOutcomeSummary({ card }: { card: Card }) {
  const outcome = card.outcome

  if (!outcome || !completedOutcome({ outcome })) {
    return null
  }

  return {
    state: outcome.state,
    note: outcome.note,
    at: card.doneAt ?? null,
  }
}

export interface TaskJson {
  id: string
  title: string
  project: string | null
  titan: string
  rank: number | null
  status: TaskJsonStatus | null
  outcome: ReturnType<typeof completedOutcomeSummary>
  hidden?: boolean
}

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
    pause: card.pause ?? null,
    interruptedWork: card.interruptedWork ?? null,
    goal: card.brief ?? null,
    project: card.project ?? null,
    titan,
    parent: card.parentId ?? null,
    rank: card.rank ?? null,
    status: statusWord({
      state,
      card,
    }),
    outcome: completedOutcomeSummary({ card }),
    hidden: !liveTask({ card }),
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
