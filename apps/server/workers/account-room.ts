import { titanIds } from '#core/home-migration.ts'
import { loadTitan } from '#core/store.ts'
import { TitanError } from '#store/errors.ts'
import type { EffectiveQuota, QuotaWindow } from '#usage/usage.service.ts'
import type { AgentSession } from './model.ts'

const FULL_PERCENT = 100
const SHORTEST_TIME_LEFT = 0.01

// What is left for each percent of the time left: at 1 a window lasts exactly to its reset at an even pace.
const EVEN_PACE = 1

export interface Room {
  window: string
  left: number
  pace: number
}

function roomIn({ window }: { window: QuotaWindow }): Room | undefined {
  const neverOpened = !window.resetsAt && window.used === 0
  const resetSince = Date.parse(window.resetsAt ?? '') <= Date.now()
  const untouched = neverOpened || resetSince
  const timeLeft = untouched ? FULL_PERCENT : window.timeLeft

  if (timeLeft === undefined) {
    return undefined
  }

  const left = untouched ? FULL_PERCENT : FULL_PERCENT - window.used

  return {
    window: window.label,
    left,
    pace: left / Math.max(
      timeLeft,
      SHORTEST_TIME_LEFT,
    ),
  }
}

export function tightestRoom({
  scopes,
  windows = [],
}: {
  scopes: EffectiveQuota[]
  windows?: QuotaWindow[]
}): Room | undefined {
  const known = scopes.filter(({ status }) => status === 'known')
  const bounds = new Set(known.flatMap(({ boundedBy }) => boundedBy ?? []))
  const rooms = windows
    .filter(({ id }) => id !== undefined && bounds.has(id))
    .flatMap(window => roomIn({ window }) ?? [])

  return rooms.toSorted((
    a,
    b,
  ) => a.pace - b.pace)[0]
}

export function roomPerAgent({
  room,
  agents,
  keepsRoom,
}: {
  room?: Room
  agents: number
  keepsRoom: boolean
}): number | undefined {
  if (!room) {
    return undefined
  }

  const free = keepsRoom ? room.pace - EVEN_PACE : room.pace

  return free / (agents + 1)
}

// ponytail: every agent counts as an even pace, whatever its model or plan; measure each agent's use if visitors turn out to cost far more or less.
export const sparesRoom = ({ perAgent }: { perAgent?: number }): boolean =>
  perAgent !== undefined && perAgent >= EVEN_PACE

// The account of each task whose start has chosen one but whose session is not saved yet.
const starting = new Map<string, string>()

export function startChosen({
  task,
  account,
}: {
  task: string
  account: string
}): void {
  starting.set(
    task,
    account,
  )
}

export function startSettled({ task }: { task: string }): void {
  starting.delete(task)
}

function sessionsOf({ titanId }: { titanId: string }): AgentSession[] {
  try {
    return Object.values(loadTitan({ titanId }).state.sessions ?? {})
  } catch (error) {
    if (error instanceof TitanError) {
      return []
    }

    throw error
  }
}

export function agentsOnAccounts(): Map<string, number> {
  const agents = new Map<string, string>()

  for (const session of titanIds().flatMap(titanId => sessionsOf({ titanId }))) {
    const {
      account,
      agentId,
    } = session.agent
    const working = (session.sessionActivity ?? session.activity) === 'working'

    if (account && working && !agentId) {
      agents.set(
        session.taskId ?? session.id,
        account,
      )
    }
  }

  for (const [
    task,
    account,
  ] of starting) {
    agents.set(
      task,
      account,
    )
  }

  const counts = new Map<string, number>()

  for (const account of agents.values()) {
    counts.set(
      account,
      (counts.get(account) ?? 0) + 1,
    )
  }

  return counts
}
