import type { AccountReading, QuotaWindow } from '#usage/usage.service.ts'
import { quotaResetTime, windowWords } from './quota-state.ts'

const HOUR_MS = 60 * 60_000
const FULL_PERCENT = 100
const SAME_RESET_MS = 10 * 60_000

// Measured on real tasks: three of four worked an hour or less in their first five hours.
const USUAL_WORK_HOURS = 1

// Percentages arrive as whole numbers, so less than this says nothing about one agent.
const ENOUGH_PERCENT = 3
const ENOUGH_AGENT_HOURS = 0.25

interface Use {
  used: number
  resetsAt?: string
  at: number
  agents: number
  percent: number
  agentHours: number
}

// ponytail: kept in memory and averaged since the server started; save it, or let old use fade, if plans change often.
const uses = new Map<string, Use>()

const keyOf = ({
  account,
  window,
}: {
  account: string
  window: QuotaWindow
}) => `${account}\n${window.label}`

const sameReset = ({
  before,
  window,
}: {
  before: Use
  window: QuotaWindow
}) => Math.abs(Date.parse(before.resetsAt ?? '') - Date.parse(window.resetsAt ?? '')) < SAME_RESET_MS

export function countAgentUse({
  account,
  reading,
  agents,
}: {
  account: string
  reading: AccountReading
  agents: number
}): void {
  for (const window of reading.windows) {
    const key = keyOf({
      account,
      window,
    })
    const before = uses.get(key)

    if (before && before.at >= reading.readAt) {
      continue
    }

    const counts = before && sameReset({
      before,
      window,
    })
    const hours = counts ? (reading.readAt - before.at) / HOUR_MS : 0
    const spent = counts ? Math.max(
      0,
      window.used - before.used,
    ) : 0
    uses.set(
      key,
      {
        used: window.used,
        resetsAt: window.resetsAt,
        at: reading.readAt,
        agents,
        percent: (before?.percent ?? 0) + spent,
        agentHours: (before?.agentHours ?? 0) + hours * ((before?.agents ?? 0) + agents) / 2,
      },
    )
  }
}

function agentsThatFit({
  account,
  window,
}: {
  account: string
  window: QuotaWindow
}): number | undefined {
  const use = uses.get(keyOf({
    account,
    window,
  }))
  const measured = use && use.percent >= ENOUGH_PERCENT && use.agentHours >= ENOUGH_AGENT_HOURS

  if (!measured || window.timeLeft === undefined || window.hours === undefined) {
    return undefined
  }

  const hoursToReset = window.hours * window.timeLeft / FULL_PERCENT
  const work = Math.min(
    USUAL_WORK_HOURS,
    hoursToReset,
  )
  const perAgent = use.percent / use.agentHours * work

  return Math.floor((FULL_PERCENT - window.used) / perAgent)
}

export function crowdedWords({
  account,
  label,
  windows = [],
  agents,
}: {
  account: string
  label: string
  windows?: QuotaWindow[]
  agents: number
}): string | undefined {
  const open = windows.filter(({
    forModel,
    used,
  }) => !forModel && used < FULL_PERCENT)

  for (const window of open) {
    const fit = agentsThatFit({
      account,
      window,
    })

    if (fit === undefined || agents + 1 <= fit || !window.resetsAt) {
      continue
    }

    const limit = `${windowWords({ window: window.label })} of ${label}`
    const reset = quotaResetTime({ at: window.resetsAt })

    return `about ${fit} ${fit === 1 ? 'agent fits' : 'agents fit'} into what is left of ${limit} until the reset at ${reset}; this start makes ${agents + 1}`
  }

  return undefined
}
