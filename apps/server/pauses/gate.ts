import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { taskDone } from '#tasks/select.ts'
import { TitanError } from '#store/errors.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Pause, PauseScope } from './model.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { accountTryKey, accountWait, quotaReason, quotaWaitId } from '#accounts/quota-state.ts'
import { agentActivity } from '#workers/activity.ts'
import { pendingSteering } from '#messages/steering.ts'
import type { AgentSession } from '#workers/model.ts'
import { ownerActor } from '#titan/actors.ts'
import type { TitanMessage } from '#titan/model.ts'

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

const QUOTA_STOP = 'quota:'

export const waitsForQuota = ({ message }: { message: TitanMessage }) =>
  typeof message.quotaWaiting === 'string' && !message.received && !message.stopped && !message.failure

export const stoppedByLimit = ({ card }: { card?: Pick<Card, 'interruptedWork'> }) =>
  card?.interruptedWork?.id.startsWith(QUOTA_STOP) === true

export const messagesWaitForWorker = ({ card }: { card: Card }): boolean =>
  !!card.replies?.some(reply => reply.worker && reply.state === 'queued') || pendingSteering({ card }).length > 0

export const workerWaitsForAccount = ({ card }: { card: Card }): boolean =>
  messagesWaitForWorker({ card }) || stoppedByLimit({ card }) && !taskDone({ card })

export const titanWaitsForAccount = ({
  state,
}: {
  state: Pick<TitanState, 'cards' | 'titanMessages'>
}): boolean => stoppedByLimit({ card: state.cards[TITAN_CARD] })
  || !!state.titanMessages?.some(message => waitsForQuota({ message }))

export function workerNeedsAccount({
  card,
  sessions,
}: {
  card: Card
  sessions?: Record<string, AgentSession>
}): boolean {
  const working = agentActivity({
    card,
    sessions,
    ownSessionOnly: true,
  }) === 'working'

  return working || !!workToResume({ card }) || workerWaitsForAccount({ card })
}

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
  state: Pick<TitanState, 'pause' | 'projectPauses' | 'accountWaits' | 'accountTries' | 'accountLabels' | 'config' | 'titanAgent'>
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
  const tried = selected && state.accountTries?.[accountTryKey({
    account: selected,
    titanId: state.config?.id,
    task: card?.id ?? TITAN_CARD,
  })]
  const trying = tried && (!inputs || inputs.some(input => tried.inputs.includes(input)))

  if (!selected || !wait || trying || wait.until && Date.parse(wait.until) <= now) {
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

export function requireNotPaused({
  state,
  card,
}: Pick<Parameters<typeof runBlocker>[0], 'state' | 'card'>): void {
  const pause = runBlocker({
    state,
    card,
    account: null,
  })

  if (pause) {
    throw new TitanError({
      code: 'PAUSED',
      message: `Work is paused: ${pause.reason}`,
      help: [`Resume ${card?.id ?? TITAN_CARD} or send a message; a project or Titan pause must also be resumed`],
    })
  }
}
