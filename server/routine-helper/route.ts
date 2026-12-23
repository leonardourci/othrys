import { waitingOnOwner } from '#tasks/worker-wait.ts'
import { titanCandidate } from '#titan/agent-choice.ts'
import { existsSync } from 'node:fs'
import { accountFor } from '#workers/account-choice.ts'
import { effectiveDispatch, loginFolder, type EffectiveDispatch } from '#workers/dispatch-config.ts'
import { fittedModels } from '#workers/dispatch.ts'
import { accountWait } from '#workers/quota-state.ts'
import type { TitanState } from '#core/model.ts'
import type { AgentConfig } from '#workers/model.ts'
import { type WakeKind } from '#titan/wake-reasons.ts'
import { readSettings } from '#settings/store.ts'
import { HELPER_MODELS, type HelperModels, type HelperSetting } from '#settings/model.ts'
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

type HelperScope = 'routine'
export type HelperAction = 'reply' | 'continue'

// The helper the settings ask for, before an automatic one gets its harness. The helper can no longer be turned off, so off reads as auto; only the test server keeps it off.
function helperChoice({
  state,
  keepOff,
}: {
  state: Pick<TitanState, 'config'>
  keepOff?: boolean
}): Exclude<HelperSetting, 'off'> | undefined {
  const helper = readSettings({ titanId: state.config?.id }).settings.helper

  if (helper !== 'off') {
    return helper
  }

  return keepOff ? undefined : 'auto'
}

// The first of the helper's models that can start: its account registered for its harness and its login folder present. A model whose account waits on its quota goes after the others.
function firstModel({
  helper,
  state,
  effective,
}: {
  helper: HelperModels
  state: TitanState
  effective: EffectiveDispatch
}): AgentConfig | undefined {
  const ready = fittedModels({ list: helper }).flatMap(model => {
    const registered = model.account === undefined
      || effective.accounts[model.account]?.provider === model.harness

    if (!registered) {
      return []
    }

    const {
      name,
      account,
    } = accountFor({
      effective,
      harness: model.harness,
      prefer: model.account,
    })
    const present = !account || account.provider === 'agent' || existsSync(loginFolder({ account }))

    return present ? [
      {
        model,
        name,
      },
    ] : []
  })
  const free = ready.find(({
    model,
    name,
  }) => !accountWait({
    waits: state.accountWaits,
    account: name,
    model: model.model,
  }))

  return (free ?? ready[0])?.model
}

export function helperAgent({
  state,
  effective = effectiveDispatch(),
  keepOff,
}: {
  state: TitanState
  // The dispatch the caller already read; the saved one otherwise.
  effective?: EffectiveDispatch
  keepOff?: boolean
}): AgentConfig | undefined {
  const helper = helperChoice({
    state,
    keepOff,
  })

  if (helper === undefined || helper !== 'auto' && !('models' in helper)) {
    return helper
  }

  if (helper !== 'auto') {
    return firstModel({
      helper,
      state,
      effective,
    })
  }

  const { harness } = titanCandidate({
    state,
    dispatch: effective.dispatch,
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

  if (!card || isManagedTask({ card }) || card.pause || waitingOnOwner({card})) {
    return undefined
  }

  return 'routine'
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
