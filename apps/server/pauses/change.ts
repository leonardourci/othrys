import { readEvents } from '#store/event-log.ts'
import { randomUUID } from 'node:crypto'
import type { Meta } from '#cli/command-meta.ts'
import { OTHRYS_ACTOR, ownerActor, localAgentName } from '#titan/actors.ts'
import { applyDecision } from '#store/decision.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanState } from '#store/model.ts'
import { agentRequest } from '#cli/request-context.ts'
import type { Writer } from '#store/writer.ts'
import { unreadSettings } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import type { Pause, PauseScope } from './model.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { scopeIncludes, workToResume } from './gate.ts'
import type { Card } from '#tasks/model.ts'
import { askAgainAfterStop } from '#memory/inscribe-compact.ts'
import { pendingSteering } from '#messages/steering.ts'

export function requirePauseAuthority({
  state,
  meta,
  ask,
  message,
}: {
  state: TitanState
  meta: Meta
  ask?: string
  message?: string
}): void {
  const agent = agentRequest() || !ownerActor({ actor: meta.actor }) || meta.actor.startsWith('agent:')

  if (!agent) {
    return
  }

  let source = state.titanMessages?.find(entry => entry.id === message)

  if (!source && message && state.config) {
    const replyId = message.replace(
      /^reply:/,
      '',
    )
    const card = Object.values(state.cards).find(card =>
      card.replies?.some(reply => reply.id === replyId))
    const event = readEvents({
      titanId: state.config.id,
      cardId: card?.id,
      types: ['card.replied'],
    }).find(event => event.type === 'card.replied'
      && event.data.reply === replyId && event.data.text !== undefined)

    if (event?.type === 'card.replied' && event.data.text !== undefined) {
      source = {
        id: message,
        text: event.data.text,
        actor: event.actor,
        at: event.at,
        action: 'send',
        titan: state.config.titan.id,
      }
    }
  }

  const words = source?.enteredText ?? source?.text
  const fromOwner = source && ownerActor({ actor: source.actor }) && !source.actor.startsWith('agent:')

  if (!ask || !message || !source || source.toOwner || !fromOwner || words !== ask) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'An agent must supply --ask with the owner’s exact words and --message with that owner message’s ID',
    })
  }
}

const projectNamed = ({
  state,
  folder,
}: {
  state: TitanState
  folder: string
}) => {
  const project = state.projects?.find(item => projectFolderName({ name: item.name }) === folder)

  return project?.name ?? folder
}

const waitingForWork = ({ card }: { card: Card }) => {
  const queuedWorkerMessage = card.replies?.some(reply => reply.worker && reply.state === 'queued') ?? false

  return queuedWorkerMessage || pendingSteering({ card }).length > 0
}

const needsDivider = ({
  card,
  resume,
  stoppedTasks,
}: {
  card: Card
  resume: boolean
  stoppedTasks: Set<string>
}) => {
  if (resume && workToResume({ card })) {
    return true
  }

  if (!resume && stoppedTasks.has(card.id)) {
    return true
  }

  return waitingForWork({ card })
}

interface PauseChange {
  writer: Writer
  scope: PauseScope
  resume: boolean
  meta: Meta
  ask?: string
  message?: string
  stopped?: {
    task: string
    jobs: string[]
  }[]
}

export function changePause({
  sourceState,
  ...change
}: PauseChange & { sourceState?: TitanState }): void {
  const {
    writer,
    scope,
    resume,
    meta,
    ask,
    message,
  } = change
  requirePauseAuthority({
    state: sourceState ?? writer.state,
    meta,
    ask,
    message,
  })
  const unread = resume && 'titan' in scope && unreadSettings()

  if (unread) {
    throw new TitanError({
      code: 'CONFLICT',
      message: unread,
    })
  }

  recordPause(change)
}

export function recordPause({
  writer,
  scope,
  resume,
  meta,
  ask,
  message,
  stopped = [],
}: PauseChange): void {
  if ('project' in scope) {
    scope = { project: projectFolderName({ name: scope.project }) }
  }

  const name = localAgentName({ actor: meta.actor }) ?? meta.actor
  const by = meta.actor === OTHRYS_ACTOR ? 'Othrys' : 'you'
  const stopNotice = ({ subject }: { subject: string }) => ask
    ? `Stopped by ${name}${subject}, you asked: ${ask}`
    : `Stopped by ${by}${subject}`
  const reason = meta.reason?.trim() || ask || stopNotice({ subject: '' })
  const pause: Pause | null = resume ? null : {
    id: meta.id ?? randomUUID(),
    at: meta.at,
    actor: meta.actor,
    reason,
    ...(ask && message ? {
      ask: {
        text: ask,
        message,
      },
    } : {}),
  }
  const id = pause?.id ?? meta.id ?? randomUUID()

  if (writer.state.eventIds[id] !== undefined) {
    return
  }

  applyDecision({
    writer,
    decision: titanEvent({
      state: writer.state,
      meta: {
        ...meta,
        id,
      },
      cardId: 'task' in scope ? scope.task : TITAN_CARD,
      change: {
        type: 'scope.pause',
        data: {
          scope,
          pause,
          stopped,
        },
      },
    }),
  })
  const stoppedTasks = new Set(stopped.map(work => work.task))

  if (stoppedTasks.has(TITAN_CARD)) {
    askAgainAfterStop({
      writer,
      at: meta.at,
    })
  }

  const cards = Object.values(writer.state.cards).filter(card => scopeIncludes({
    scope,
    card,
  }) && ('task' in scope || needsDivider({
    card,
    resume,
    stoppedTasks,
  })))
  const chats = [
    ...new Set([
      ...('task' in scope ? [] : [TITAN_CARD]),
      ...cards.map(card => card.id),
    ]),
  ]
  const project = 'project' in scope ? projectNamed({
    state: writer.state,
    folder: scope.project,
  }) : undefined
  const paused = 'task' in scope ? 'this task' : project
  const subject = project ? `: ${project}` : ''

  const divider = () => {
    if (paused && !ask) {
      return `${by === 'Othrys' ? by : 'You'} ${resume ? 'resumed' : 'paused'} ${paused}`
    }

    return resume ? `Resumed${subject}` : stopNotice({ subject })
  }

  for (const task of chats) {
    applyDecision({
      writer,
      decision: titanEvent({
        state: writer.state,
        cardId: task,
        meta: {
          actor: 'othrys',
          at: meta.at,
          id: `${id}:notice:${task}`,
        },
        change: {
          type: 'titan.message',
          data: {
            action: 'worker',
            kind: 'divider',
            text: divider(),
            titan: writer.state.config?.titan.id ?? 'default',
            ...(task === TITAN_CARD ? {} : { task }),
          },
        },
      }),
    })
  }
}
