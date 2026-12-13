import type { AnswerMessage, Card } from '#tasks/model.ts'
import type { TitanState } from '#core/model.ts'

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

export function migrateLegacyQuestions({ state }: { state: TitanState }): void {
  Reflect.deleteProperty(
    state,
    'questionReminders',
  )
  const known = new Set((state.titanMessages ?? []).map(message => message.id))
  const added: NonNullable<TitanState['titanMessages']> = []

  for (const [
    id,
    saved,
  ] of Object.entries(state.cards)) {
    const legacy = saved as Card & {
      asks?: Ask[]
      permissions?: unknown
    }
    const card = { ...saved }
    const open = (legacy.asks ?? []).filter(ask => ask.audience === 'owner' && !ask.answered && !ask.closed)
    const messages = open.map(ask => ({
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
    })).toSorted((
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
      const worker = card.workerLog?.status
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
