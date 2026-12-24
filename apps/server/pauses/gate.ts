import type { TitanState } from '#core/model.ts'
import type { Card } from '#tasks/model.ts'
import { taskDone } from '#tasks/select.ts'
import { TitanError } from '#store/errors.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Pause, PauseScope } from './model.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { accountWait, quotaReason, quotaWaitId } from '#workers/quota-state.ts'
import { agentActivity } from '#workers/activity.ts'
import { pendingSteering } from '#workers/steering.ts'
import type { AgentSession } from '#workers/model.ts'
import { ownerActor } from '#core/actors.ts'

export function projectPause({
  pauses,
  project,
}: {
  pauses: TitanState['projectPauses']
  project?: string
}): Pause | undefined {
  const key = project && projectFolderName({ name: project })

  return key && pauses && Object.hasOwn(
    pauses,
    key,
  ) ? pauses[key] : undefined
}

export function scopeIncludes({
  scope,
  card,
}: {
  scope: PauseScope
  card: Pick<Card, 'id' | 'project'>
}): boolean {
  if ('titan' in scope) {
    return true
  }

  if ('task' in scope) {
    return card.id === scope.task
  }

  return !!card.project
    && projectFolderName({ name: card.project }) === projectFolderName({ name: scope.project })
}

export const workToResume = ({ card }: { card: Card }) =>
  taskDone({ card }) ? undefined : card.interruptedWork

// An idle worker keeps its account but neither runs on it nor waits for it.
export function workerNeedsAccount({
  card,
  cards,
  sessions,
}: {
  card: Card
  cards?: Record<string, Card>
  sessions?: Record<string, AgentSession>
}): boolean {
  const working = agentActivity({
    card,
    cards,
    sessions,
    ownSessionOnly: true,
  }) === 'working'
  const queued = card.replies?.some(reply => reply.worker && reply.state === 'queued')

  return working || !!queued || !!workToResume({ card }) || pendingSteering({ card }).length > 0
}

// A Titan nobody has written to yet has an account but does not use it.
export const titanNeedsAccount = ({
  state,
}: {
  state: Pick<TitanState, 'cards' | 'titanOwnerMessage' | 'titanMessages'>
}): boolean => !!state.cards[TITAN_CARD]?.agent || !!state.titanOwnerMessage
  || !!state.titanMessages?.some(message => message.action === 'send' && ownerActor({ actor: message.actor }))

export function runBlocker({
  state,
  card,
  account,
  model,
  inputs,
  now = Date.now(),
}: {
  state: Pick<TitanState, 'pause' | 'projectPauses' | 'accountWaits' | 'accountProbes' | 'accountLabels' | 'config' | 'titanAgent'>
  card?: Pick<Card, 'id' | 'project' | 'pause' | 'agent' | 'settings'>
  account?: string | null
  model?: string
  inputs?: readonly string[]
  now?: number
}): (Pause & {
  account?: string
  until?: string
}) | undefined {
  const pause = state.pause ?? projectPause({
    pauses: state.projectPauses,
    project: card?.project,
  }) ?? card?.pause

  if (pause) {
    return pause
  }

  let selected = account

  if (selected === undefined) {
    selected = card?.agent?.account

    if (!card || card.id === TITAN_CARD) {
      selected = state.config?.titan.agent?.account ?? state.titanAgent?.account ?? selected
    }
  }

  const titanModel = !card || card.id === TITAN_CARD
    ? state.config?.titan.agent?.model ?? state.titanAgent?.model : undefined
  const selectedModel = model ?? titanModel ?? card?.settings?.model
  const wait = accountWait({
    waits: state.accountWaits,
    account: selected ?? undefined,
    model: selectedModel,
  })
  const probe = selected && state.accountProbes?.[selected]
  const probing = probe && probe.scope === `${state.config?.id}:${card?.id ?? TITAN_CARD}`
    && (!inputs || inputs.includes(probe.input))

  if (!selected || !wait || probing || wait.until && Date.parse(wait.until) <= now) {
    return
  }

  return {
    id: quotaWaitId({
      account: selected,
      wait,
    }),
    at: wait.seenAt,
    actor: 'provider',
    account: selected,
    until: wait.until,
    reason: quotaReason({
      account: selected,
      labels: state.accountLabels,
      wait,
    }),
  }
}

export function mayRun({ ...input }: Parameters<typeof runBlocker>[0]): boolean {
  return runBlocker(input) === undefined
}

export function requireMayRun({ ...input }: Parameters<typeof runBlocker>[0]): void {
  const pause = runBlocker(input)

  if (pause) {
    const scope = input.card?.id ?? TITAN_CARD
    throw new TitanError({
      code: pause.account ? 'OUT_OF_QUOTA' : 'PAUSED',
      message: pause.account ? pause.reason : `Work is paused: ${pause.reason}`,
      help: [`Resume ${scope} or send a message; a project or Titan pause must also be resumed`],
    })
  }
}
