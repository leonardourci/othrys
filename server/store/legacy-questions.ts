import type { AnswerMessage, Card } from '#tasks/model.ts'
import type { TitanState } from '#core/model.ts'
import type { AgentSession, SteeringMessage } from '#workers/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'

type AskAudience = 'titan' | 'owner'
const LEGACY_PROMPTS = new Set([
  'permission',
  'question',
  'form',
  'plan',
  'input',
])

export interface Ask {
  id: string
  at: string
  actor: string
  audience: AskAudience

  kind?: 'merge' | 'go'
  hold?: {
    id: string
    at: string
    actor: string
    reason: string
  }
  url?: string
  choice?: string
  closed?: {
    id: string
    at: string
    reason: string
    evidence: string
  }
  question: string
  context?: string
  details?: string
  options?: {
    label: string
    description?: string
  }[]
  // KEEP: Legacy logs store this as a one-based option number.
  recommended?: number
  escalated?: {
    id: string
    at: string
    actor: string
    reason?: string
    question?: string
    context?: string
  }
  answered?: string
  answeredAt?: string
  fromMessage?: AnswerMessage
  mergeHold?: Pick<Ask, 'answered' | 'answeredAt' | 'fromMessage' | 'choice'>
  reaskedAt?: string
  answerRound?: string
  deferredUntil?: string
  deferredFromMessage?: AnswerMessage
}

interface LegacyPermission {
  id: string
  status: string
  tool: string
  input?: Record<string, unknown>
  description?: string
  questions?: {
    question: string
    options: {
      label: string
      description?: string
    }[]
  }[]
  form?: {
    name: string
    title?: string
    options?: string[]
  }[]
  at?: string
  actor?: string
}

type LegacySteering = SteeringMessage & {
  awaiting?: {
    chased?: string
    unanswered?: string
    resolved?: string
  }
}

function permissionText({ request }: { request: LegacyPermission }): string {
  return [
    request.description,
    ...(request.questions ?? []).flatMap(question => [
      question.question,
      ...question.options.map(option => option.description
        ? `${option.label}: ${option.description}` : option.label),
    ]),
    ...(request.form ?? []).map(field => [
      field.title ?? field.name,
      ...field.options ?? [],
    ].join(': ')),
    `${request.tool}: ${JSON.stringify(request.input ?? {})}`,
  ].filter(Boolean).join('\n\n')
}

export function migrateLegacyQuestions({ state }: { state: TitanState }): void {
  Reflect.deleteProperty(
    state,
    'questionReminders',
  )
  const known = new Set((state.titanMessages ?? []).map(message => message.id))
  const added: NonNullable<TitanState['titanMessages']> = []
  const sessionPermissions = new Map<string, LegacyPermission[]>()

  for (const saved of Object.values(state.sessions ?? {})) {
    const session = saved as AgentSession & {
      permissions?: LegacyPermission[]
    }
    const titanSession = state.config?.titan.session === session.id
    const task = session.taskId ?? (titanSession ? TITAN_CARD : undefined)

    if (task && session.permissions?.length) {
      sessionPermissions.set(
        task,
        [
          ...sessionPermissions.get(task) ?? [],
          ...session.permissions,
        ],
      )
    }
  }

  for (const [
    id,
    saved,
  ] of Object.entries(state.cards)) {
    const legacy = saved as Omit<Card, 'steering'> & {
      asks?: Ask[]
      permissions?: LegacyPermission[]
      steering?: LegacySteering[]
    }
    const card = { ...saved }
    const open = (legacy.asks ?? []).filter(ask => ask.audience === 'owner' && !ask.answered && !ask.closed)
    const questions = open.map(ask => ({
      id: `legacy-owner:${id}:${ask.id}`,
      task: id,
      action: 'send' as const,
      toOwner: true,
      text: [
        ask.escalated?.question ?? ask.question,
        ask.escalated?.context ?? ask.context,
        ask.details,
        ...(ask.options ?? []).map((
          option,
          index,
        ) => {
          const recommended = ask.recommended === index + 1 ? ' (recommended)' : ''
          const description = option.description ? `: ${option.description}` : ''

          return `${option.label}${recommended}${description}`
        }),
      ].filter(Boolean).join('\n\n'),
      at: ask.reaskedAt ?? ask.escalated?.at ?? ask.at,
      actor: ask.escalated?.actor ?? ask.actor,
      titan: state.config?.titan.id ?? 'default',
    }))
    const requests = new Map((sessionPermissions.get(id) ?? []).map(request => [
      request.id,
      request,
    ]))

    for (const request of legacy.permissions ?? []) {
      requests.set(
        request.id,
        request,
      )
    }

    const permissions = [...requests.values()].filter(request => request.status === 'pending').map(request => ({
      id: `legacy-permission:${id}:${request.id}`,
      task: id,
      action: 'send' as const,
      toOwner: true,
      text: permissionText({ request }),
      at: request.at ?? card.updatedAt,
      actor: request.actor ?? 'othrys',
      titan: state.config?.titan.id ?? 'default',
    }))
    const replies = (legacy.steering ?? []).filter(message =>
      message.awaiting && !message.awaiting.resolved && !message.stopped).map(message => ({
      id: `legacy-reply:${id}:${message.id}`,
      task: id,
      action: 'send' as const,
      toOwner: true,
      text: message.text,
      at: message.at,
      actor: message.actor,
      titan: state.config?.titan.id ?? 'default',
    }))
    const messages = [
      ...questions,
      ...permissions,
      ...replies,
    ].toSorted((
      a,
      b,
    ) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))

    for (const message of messages) {
      if (!known.has(message.id)) {
        added.push(message)
        known.add(message.id)
      }
    }

    if (!Object.hasOwn(
      card,
      'needsYou',
    )) {
      const latest = messages.at(-1)
      const worker = card.workerLog?.latest
      const workerAsk = (legacy.asks ?? []).findLast(ask => ask.audience === 'titan' && ask.question === worker?.text)

      if (latest) {
        card.needsYou = {
          id: latest.id,
          text: latest.text,
          at: latest.at,
          actor: latest.actor,
          audience: 'owner',
        }
      } else if (worker?.code === 'needs-you' && !workerAsk?.answered && !workerAsk?.closed) {
        card.needsYou = {
          id: `legacy-worker:${id}`,
          text: worker.text,
          at: worker.at,
          actor: 'worker',
          audience: 'titan',
        }
      }
    }

    if (legacy.steering?.some(message => Object.hasOwn(
      message,
      'awaiting',
    ))) {
      card.steering = legacy.steering.map(message => {
        const instruction = { ...message }
        Reflect.deleteProperty(
          instruction,
          'awaiting',
        )

        return instruction
      })
    }

    Reflect.deleteProperty(
      card,
      'asks',
    )
    Reflect.deleteProperty(
      card,
      'permissions',
    )
    card.attention = card.attention.filter(item => !LEGACY_PROMPTS.has(item.kind))

    const repeat = card.reminder?.repeat as { until: string } | undefined

    if (repeat?.until === 'question-answered') {
      delete card.reminder
    }

    state.cards[id] = card
  }

  if (added.length) {
    state.titanMessages = [
      ...state.titanMessages ?? [],
      ...added,
    ]
  }

  for (const [
    id,
    saved,
  ] of Object.entries(state.sessions ?? {})) {
    const session = { ...saved }
    session.attention = session.attention.filter(item => !LEGACY_PROMPTS.has(item.kind))
    Reflect.deleteProperty(
      session,
      'permissions',
    )
    state.sessions![id] = session
  }
}
