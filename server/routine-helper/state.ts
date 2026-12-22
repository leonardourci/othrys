import type { TitanEvent, TitanState } from '#core/model.ts'
import { taskMention } from '#titan/mentions.ts'
import { handledWakesThrough } from '#titan/wake-ids.ts'
import { taskDone } from '#tasks/select.ts'
import type { AgentConfig, AgentRef } from '#workers/model.ts'

export type HelperAgent = AgentConfig & Pick<AgentRef, 'loginFolder'>

export interface HelperBatch {
  id: string
  tasks: string[]
  prompt: string
  seqs: number[]
  once?: string[]
  error?: string
  startedAt?: string
  agent?: HelperAgent
}

type HelperOutcomeStatus = 'handled' | 'still_waiting' | 'needs_main'

export type HelperOutcome = {
  task: string
  summary: string
  silent?: boolean
} & ({
  status: HelperOutcomeStatus
  audience?: never
} | {
  audience: 'routine' | 'owner'
  status?: never
})

export const needsMain = ({ outcome }: { outcome: HelperOutcome }) =>
  outcome.status === 'handled' || outcome.status === 'needs_main' || outcome.audience === 'owner'

export interface HelperUsage {
  used?: number
  window?: number
  cost?: number
  conversationCost?: number
  inputTokens?: number
}

export interface HelperUsageTotal extends Omit<HelperUsage, 'conversationCost'> {
  batches: number
  measuredBatches: number
}

export type HelperChange = {
  type: 'titan.helper-started'
  data: HelperBatch
} | {
  type: 'titan.helper-finished'
  data: {
    batch: string
    outcomes: HelperOutcome[]
    usage?: HelperUsage
    error?: string
    agentFailed?: boolean
  }
} | {
  type: 'titan.helper-acknowledged'
  data: {
    batches: string[]
    through?: number
  }
}

export interface HelperState {
  runs: Record<string, HelperBatch>
  outcomes: (HelperOutcome & {
    seq: number
    record?: string
  })[]
  handled: number[]
  wakes: string[]
  delivered?: number
  carried?: boolean
  usage?: HelperUsageTotal
  failures?: number
  cooldown?: {
    ms: number
    until: string
  }
}

const COOLDOWN_FAILURES = 2
const COOLDOWN_MS = 5 * 60_000
const COOLDOWN_MAX_MS = 60 * 60_000

export function applyHelper({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): boolean {
  if (event.type === 'titan.updates-carried') {
    if (state.helper) {
      state.helper.carried = true
    }

    return true
  }

  if (event.type !== 'titan.helper-started' && event.type !== 'titan.helper-finished'
    && event.type !== 'titan.helper-acknowledged') {
    return false
  }

  state.helper ??= {
    runs: {},
    outcomes: [],
    handled: [],
    wakes: [],
    carried: true,
  }
  const helper = state.helper

  if (event.type === 'titan.helper-started') {
    helper.runs[event.data.id] = {
      ...structuredClone(event.data),
      startedAt: event.at,
    }
  } else if (event.type === 'titan.helper-finished') {
    const batch = helper.runs[event.data.batch]
    const original = state.eventIds[`helper-finished:${event.data.batch}`]
    const alreadyFinished = original !== undefined && original < event.seq

    if (!alreadyFinished) {
      const usage = event.data.usage
      const total = helper.usage ?? {
        batches: 0,
        measuredBatches: 0,
      }
      total.batches++

      if (usage?.cost !== undefined) {
        total.cost = (total.cost ?? 0) + usage.cost
        total.measuredBatches++
      }

      if (usage?.inputTokens !== undefined) {
        total.inputTokens = (total.inputTokens ?? 0) + usage.inputTokens
      }

      if (usage?.used !== undefined) {
        total.used = usage.used
      }

      if (usage?.window !== undefined) {
        total.window = usage.window
      }

      helper.usage = total
      helper.handled.push(...batch?.seqs ?? [])
      helper.wakes.push(...batch?.once ?? [])

      if (event.data.agentFailed) {
        helper.failures = (helper.failures ?? 0) + 1

        if (helper.failures >= COOLDOWN_FAILURES) {
          const ms = helper.cooldown ? Math.min(
            helper.cooldown.ms * 2,
            COOLDOWN_MAX_MS,
          ) : COOLDOWN_MS
          helper.cooldown = {
            ms,
            until: new Date(Date.parse(event.at) + ms).toISOString(),
          }
        }
      } else if (!event.data.error) {
        delete helper.failures
        delete helper.cooldown
      }
    }

    if (batch && event.data.error) {
      batch.error = event.data.error
    } else {
      delete helper.runs[event.data.batch]
    }

    helper.outcomes.push(...event.data.outcomes.map(outcome => ({
      ...outcome,
      seq: event.seq,
      record: `${event.id}:${outcome.task}`,
    })))
  } else {
    if (event.data.through !== undefined) {
      helper.delivered = Math.max(
        helper.delivered ?? 0,
        event.data.through,
      )
    }

    for (const batch of event.data.batches) {
      delete helper.runs[batch]
    }
  }

  pruneHelper({ state })

  return true
}

// Only what the Titan still has to learn stays in the state; the log keeps every record. A closed, hidden
// card keeps an outcome only while Titan still has to be offered it: it needs Titan, is newer than the
// old `delivered` cursor and Titan has not marked its record processed. Of the outcomes that only report
// a task as still waiting, the latest per task stays. A handled update stays until Titan's wake cursor
// passes it, since no wake looks at an update at or below that cursor.
function pruneHelper({ state }: { state: TitanState }): void {
  const helper = state.helper!
  const read = handledWakesThrough({ state })
  const delivered = helper.delivered ?? 0
  const processed = state.processedUpdates ?? {}
  let recordsBySeq: Map<number, string> | undefined

  const recordOf = ({ outcome }: { outcome: HelperState['outcomes'][number] }) => {
    recordsBySeq ??= new Map(Object.entries(state.eventIds)
      .filter(([id]) => id.startsWith('helper-finished:'))
      .map(([
        id,
        seq,
      ]) => [
        seq,
        id,
      ]))
    const id = recordsBySeq.get(outcome.seq)
    outcome.record ??= id && `${id}:${outcome.task}`

    return outcome.record
  }

  const latestWaiting = new Map<string, HelperState['outcomes'][number]>()

  for (const outcome of helper.outcomes) {
    if (outcome.status === 'still_waiting') {
      latestWaiting.set(
        outcome.task,
        outcome,
      )
    }
  }

  helper.handled = helper.handled.filter(seq => seq > read)
  helper.outcomes = helper.outcomes.filter(outcome => {
    if (outcome.status === 'still_waiting' && latestWaiting.get(outcome.task) !== outcome) {
      return false
    }

    const card = state.cards[outcome.task]

    if (!card?.hidden || !taskDone({ card })) {
      return true
    }

    return needsMain({ outcome })
      && outcome.seq > delivered
      && !processed[`record:${recordOf({ outcome })}`]
  })
}

export const handbackId = ({ id }: { id: string }) => `helper-handback:${id}`

// Batches the helper handed back with an error; their tasks are main's until it has seen them.
export function failedBatches({ state }: { state: TitanState }): HelperBatch[] {
  return Object.values(state.helper?.runs ?? {}).filter(batch => batch.error)
}

export const wakeHandled = ({
  state,
  id,
}: {
  state: TitanState
  id: string
}) =>
  `${id}:hosted` in state.eventIds || (state.helper?.wakes ?? []).includes(id)

export const coolingDown = ({
  state,
  now,
}: {
  state: TitanState
  now: number
}) => Date.parse(state.helper?.cooldown?.until ?? '') > now

export function activeHelperBatches({ state }: { state: TitanState }): HelperBatch[] {
  return Object.values(state.helper?.runs ?? {}).filter(batch => !batch.error)
}

export function helperLeases({ state }: { state: TitanState }): string[] {
  const batches = activeHelperBatches({ state })

  if (!batches.length) {
    return ['Active helper leases: none']
  }

  return [
    'Active helper leases (leave these tasks until the grant ends; do not retry a leased action):',
    ...batches.flatMap(batch => batch.tasks.map(task => `- ${taskMention({
      id: task,
      title: state.cards[task]?.title ?? task,
    })} held by helper:${batch.id}, started ${batch.startedAt ?? 'unknown'}`)),
  ]
}
