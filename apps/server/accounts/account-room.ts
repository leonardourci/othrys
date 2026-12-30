import { loadTitan } from '#store/store.ts'
import { readableTitans } from '#store/home-migration.ts'
import { onlyAccountOf, type TitanLimit } from '#titan/limit.ts'
import type { EffectiveQuota, ModelQuota, QuotaWindow } from './usage.service.ts'
import { ONE_MILLION } from './dispatch-check.ts'
import type { Candidate } from './dispatch-config.ts'
import { CLAUDE_ALIASES } from '#agents/model-name.ts'
import { windowWords } from './quota-state.ts'

const FULL_PERCENT = 100
const SHORTEST_TIME_LEFT = 0.01

const EVEN_PACE = 1
const MINUTE_MS = 60_000
const MINUTES_PER_HOUR = 60

interface Room {
  window: string
  left: number
  timeLeft: number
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
    timeLeft: Math.max(
      timeLeft,
      SHORTEST_TIME_LEFT,
    ),
  }
}

function nativeModel({
  candidate,
  rows,
}: {
  candidate: Candidate
  rows?: ModelQuota[]
}): ModelQuota | undefined {
  const id = candidate.model?.replace(
    ONE_MILLION,
    '',
  )

  return rows?.find(row => row.id === id || (candidate.harness === 'claude' && id && CLAUDE_ALIASES.includes(id) && row.id.startsWith(`claude-${id}-`)))
}

function exhausted({ effective }: { effective: EffectiveQuota }): boolean {
  return effective.runway?.status === 'exhausted_now' || (effective.status === 'known' && effective.effectivePercentRemaining !== undefined && effective.effectivePercentRemaining <= 0)
}

export const usedUp = ({
  room,
  scopes,
}: {
  room?: Room
  scopes: EffectiveQuota[]
}): boolean => room ? room.left <= 0 : scopes.some(effective => exhausted({ effective }))

export function quotaScopes({
  candidate,
  reading,
}: {
  candidate: Candidate
  reading: {
    effective?: EffectiveQuota
    models?: ModelQuota[]
  }
}): EffectiveQuota[] {
  const row = nativeModel({
    candidate,
    rows: reading.models,
  })

  return [
    reading.effective,
    row?.state?.stale ? undefined : row?.effective,
  ].filter((scope): scope is EffectiveQuota => Boolean(scope))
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
  ) => a.left / a.timeLeft - b.left / b.timeLeft)[0]
}

export function quotaPriority({
  scopes,
  agents,
}: {
  scopes: EffectiveQuota[]
  agents: number
}): number | undefined {
  const scores = scopes.flatMap(({ selection }) => {
    const score = selection?.spendPriority
    const scored = selection?.status === 'known' && typeof score === 'number' && Number.isFinite(score)

    return scored ? [score] : []
  })

  if (!scores.length) {
    return undefined
  }

  const score = Math.min(...scores)

  return score < 0 ? score * (agents + 1) : score / (agents + 1)
}

interface QuotaRank {
  exhausted?: boolean
  priority?: number
  projectedExhaustion: boolean
  agents: number
}

export function compareQuota({
  left,
  right,
}: {
  left: QuotaRank
  right: QuotaRank
}): number {
  const exhaustion = Number(Boolean(left.exhausted)) - Number(Boolean(right.exhausted))

  if (exhaustion) {
    return exhaustion
  }

  const { priority: leftPriority } = left
  const { priority: rightPriority } = right

  if (leftPriority === undefined || rightPriority === undefined) {
    return Number(rightPriority !== undefined) - Number(leftPriority !== undefined)
  }

  return Number(left.projectedExhaustion) - Number(right.projectedExhaustion)
    || rightPriority - leftPriority
    || left.agents - right.agents
}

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
  limit?: TitanLimit
}): {
  room?: Room
  priority?: number
  projectedExhaustion: boolean
  agents: number
  sparesRoom: boolean
  keepsRoom?: string
  words: string
} {
  const room = tightestRoom({
    scopes,
    windows,
  })
  const otherTitan = limit && onlyAccountOf({
    limit,
    account: name,
  })
  const keepsRoom = otherTitan && `keeps room for Titan ${otherTitan}`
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
    agents,
    priority: quotaPriority({
      scopes,
      agents,
    }),
    projectedExhaustion: scopes.some(scope => scope.runway?.status === 'projected_exhaustion'),
    sparesRoom: room !== undefined && room.left >= room.timeLeft * (EVEN_PACE + agents + 1),
    keepsRoom,
    words,
  }
}

const accountOfStartingTask = new Map<string, string>()

export function startChosen({
  task,
  account,
}: {
  task: string
  account: string
}): void {
  accountOfStartingTask.set(
    task,
    account,
  )
}

export function startSettled({ task }: { task: string }): void {
  accountOfStartingTask.delete(task)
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
  ] of accountOfStartingTask) {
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
