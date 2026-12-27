import { inPolis } from '#poleis/poleis.service.ts'
import { waitingOnOwner } from '#tasks/worker-wait.ts'
import { titanCandidate } from '#titan/agent-choice.ts'
import { existsSync } from 'node:fs'
import { titanDispatch } from '#accounts/titan-dispatch.ts'
import { loginFolder, type EffectiveDispatch } from '#accounts/dispatch-config.ts'
import { fittedModels } from '#accounts/dispatch.ts'
import { harnessAccounts } from '#accounts/account-choice.ts'
import { accountWait } from '#accounts/quota-state.ts'
import type { TitanState } from '#store/model.ts'
import type { AgentConfig } from '#workers/model.ts'
import { type WakeKind } from '#titan/wake-reasons.ts'
import { readSettings } from '#settings/store.ts'
import { HELPER_MODELS, type HelperModels, type HelperSetting } from '#settings/model.ts'
import { isManagedTask } from '#tasks/select.ts'
import { supportsRoutineHelper } from '#agents/providers.ts'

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

function helperChoice({
  state,
  keepOff,
  effective,
}: {
  state: Pick<TitanState, 'config'>
  keepOff?: boolean
  effective: EffectiveDispatch
}): Exclude<HelperSetting, 'off'> | undefined {
  const global = effective.dispatch.helper

  if (global !== undefined) {
    return global
  }

  const helper = readSettings({ titanId: state.config?.id }).settings.helper

  if (helper !== 'off') {
    return helper
  }

  return keepOff ? undefined : 'auto'
}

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
    if (!supportsRoutineHelper({ harness: model.harness })) {
      return []
    }

    const chosen = model.account !== undefined && inPolis({
      limit: effective.polis,
      account: model.account,
    }) ? [model.account] : []
    const names = model.account === undefined ? harnessAccounts({
      effective,
      harness: model.harness,
    }) : chosen

    return names.flatMap(name => {
      const account = effective.accounts[name]
      const present = account?.provider === model.harness
        && (model.harness === 'agent' || existsSync(loginFolder({ account })))

      return present ? [
        {
          model: {
            ...model,
            account: name,
          },
          name,
        },
      ] : []
    })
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
  effective = titanDispatch({ state }),
  keepOff,
}: {
  state: TitanState
  effective?: EffectiveDispatch
  keepOff?: boolean
}): AgentConfig | undefined {
  const helper = helperChoice({
    state,
    keepOff,
    effective,
  })

  if (helper === undefined) {
    return undefined
  }

  if (helper !== 'auto' && !('models' in helper)) {
    return supportsRoutineHelper({ harness: helper.harness }) ? helper : undefined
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

  if (!supportsRoutineHelper({ harness })) {
    return undefined
  }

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
