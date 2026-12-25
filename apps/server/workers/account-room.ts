import { loadTitan } from '#core/store.ts'
import { readableTitans } from '#core/home-migration.ts'
import { onlyAccountOf, type PolisLimit } from '#poleis/poleis.service.ts'
import type { EffectiveQuota, QuotaWindow } from '#usage/usage.service.ts'
import { windowWords } from './quota-state.ts'

const FULL_PERCENT = 100
const SHORTEST_TIME_LEFT = 0.01

// What is left for each percent of the time left: at 1 a window lasts exactly to its reset at an even pace.
const EVEN_PACE = 1
const MINUTE_MS = 60_000
const MINUTES_PER_HOUR = 60

interface Room {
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

function ageText({ readAt }: { readAt: string }): string {
  const minutes = Math.max(
    0,
    Math.round((Date.now() - Date.parse(readAt)) / MINUTE_MS),
  )
  const hours = Math.floor(minutes / MINUTES_PER_HOUR)

  return hours ? `${hours}h ${minutes % MINUTES_PER_HOUR}m` : `${minutes}m`
}

function leftWords({
  room,
  scopes,
}: {
  room?: Room
  scopes: EffectiveQuota[]
}): string {
  if (room) {
    return `${Math.round(room.left)}% of ${windowWords({ window: room.window })} left`
  }

  const known = scopes.filter(({ status }) => status === 'known')
  const percents = known.flatMap(({ effectivePercentRemaining }) => effectivePercentRemaining ?? [])

  return percents.length ? `${Math.min(...percents)}% left` : 'quota unknown'
}

const agentsWords = ({ agents }: { agents: number }): string =>
  `${agents || 'no'} ${agents === 1 ? 'agent' : 'agents'} there`

export function accountStanding({
  name,
  scopes,
  windows,
  lastGoodReadAt,
  agents,
  limit,
}: {
  name: string
  scopes: EffectiveQuota[]
  windows?: QuotaWindow[]
  lastGoodReadAt?: string
  agents: number
  limit?: PolisLimit
}): {
  room?: Room
  perAgent?: number
  keepsRoom?: string
  words: string
} {
  const room = tightestRoom({
    scopes,
    windows,
  })
  const otherPolis = limit && onlyAccountOf({
    limit,
    account: name,
  })
  const keepsRoom = otherPolis && `keeps room for polis ${otherPolis}`
  const words = [
    leftWords({
      room,
      scopes,
    }),
    ...lastGoodReadAt ? [`last good reading ${ageText({ readAt: lastGoodReadAt })} old`] : [],
    agentsWords({ agents }),
    ...keepsRoom ? [keepsRoom] : [],
  ].join(', ')

  return {
    room,
    perAgent: roomPerAgent({
      room,
      agents,
      keepsRoom: keepsRoom !== undefined,
    }),
    keepsRoom,
    words,
  }
}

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

export function agentsOnAccounts(): Map<string, number> {
  const agents = new Map<string, string>()

  const sessions = readableTitans()
    .flatMap(titanId => Object.values(loadTitan({ titanId }).state.sessions ?? {}))

  for (const session of sessions) {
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
