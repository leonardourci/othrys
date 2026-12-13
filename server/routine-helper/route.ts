import { titanCandidate } from '#titan/agent-choice.ts'
import { effectiveDispatch, type TitanDispatch } from '#workers/dispatch-config.ts'
import type { TitanEvent, TitanState } from '#core/model.ts'
import type { AgentConfig } from '#workers/model.ts'
import { eventReasons, type WakeKind } from '#titan/wake-reasons.ts'
import { readSettings } from '#settings/store.ts'
import { HELPER_MODELS, type HelperSetting } from '#settings/model.ts'
import { isManagedTask } from '#tasks/select.ts'

const NUDGES: WakeKind[] = [
  'turn ended',
  'quiet',
  'stopped',
  'wait recheck',
  'not confirmed',
  'uncovered',
]

const UPDATES: WakeKind[] = [
  'report',
  'declared',
  'checks',
  'comments',
  'conflicts',
  'changes requested',
]

const HELPER_KINDS: WakeKind[] = [
  ...NUDGES,
  ...UPDATES,
]
const HELPER_ACTIONS: HelperAction[] = [
  'reply',
  'continue',
]

const HELPER_TASKS = 3
const HELPER_INPUT_CHARS = 24_000

type HelperScope = 'routine' | 'owner'
export type HelperAction = 'reply' | 'continue'

// The helper the settings ask for, before an automatic one gets its harness.
export function helperChoice({ state }: { state: Pick<TitanState, 'config'> }): Exclude<HelperSetting, 'off'> | undefined {
  const helper = readSettings({ titanId: state.config?.id }).settings.helper

  return helper === 'off' ? undefined : helper
}

export function helperAgent({
  state,
  dispatch,
}: {
  state: TitanState
  // The dispatch the caller already read; the saved one otherwise.
  dispatch?: TitanDispatch
}): AgentConfig | undefined {
  const helper = helperChoice({ state })

  if (helper !== 'auto') {
    return helper
  }

  const { harness } = titanCandidate({
    state,
    dispatch: dispatch ?? effectiveDispatch().dispatch,
  })

  return {
    harness,
    model: HELPER_MODELS[harness],
  }
}

export function helperScope({
  state,
  task,
}: {
  state: TitanState
  task: string
}): HelperScope | undefined {
  const card = state.cards[task]

  if (!card || isManagedTask({ card }) || card.hold) {
    return undefined
  }

  return card.needsYou?.audience === 'owner' ? 'owner' : 'routine'
}

export function helperReason({
  state,
  task,
  kind,
}: {
  state: TitanState
  task: string
  kind: WakeKind
}): boolean {
  const scope = helperScope({
    state,
    task,
  })

  return !!scope && HELPER_KINDS.includes(kind)
}

export function helperEvent({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): string | undefined {
  const task = event.type === 'titan.message' ? event.data.task : event.cardId

  if (!task) {
    return undefined
  }

  const kinds = eventReasons({
    state,
    event,
  }).map(reason => reason.kind)

  return kinds.length && kinds.every(kind => helperReason({
    state,
    task,
    kind,
  })) ? task : undefined
}

// An event past the input cap waits for the next batch.
export function helperBatch({
  items,
  prompt,
}: {
  items: {
    task: string
    seq: number
  }[]
  prompt({ seqs }: { seqs: number[] }): string
}): {
  tasks: string[]
  seqs: number[]
  text: string
} | undefined {
  const sorted = [...items].sort((
    a,
    b,
  ) => a.seq - b.seq)
  const order = [...new Set(sorted.map(item => item.task))].slice(
    0,
    HELPER_TASKS,
  )
  const chosen: number[] = []
  let text = ''

  for (const item of order.flatMap(task => sorted.filter(item => item.task === task))) {
    const next = prompt({
      seqs: [
        ...chosen,
        item.seq,
      ],
    })

    if (chosen.length && next.length > HELPER_INPUT_CHARS) {
      break
    }

    chosen.push(item.seq)
    text = next
  }

  if (!chosen.length) {
    return undefined
  }

  return {
    tasks: [...new Set(sorted.filter(item => chosen.includes(item.seq)).map(item => item.task))],
    seqs: chosen,
    text,
  }
}

export function helperGrant({
  state,
  task,
  actor,
  action,
}: {
  state: TitanState
  task: string
  actor: string
  action?: HelperAction
}): boolean {
  const batch = state.helper?.runs[actor.slice('helper:'.length)]
  const scope = helperScope({
    state,
    task,
  })

  return actor.startsWith('helper:') && !!batch && !batch.error && batch.tasks.includes(task)
    && !!scope && (!action || HELPER_ACTIONS.includes(action))
}
