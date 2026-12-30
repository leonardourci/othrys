import type { TitanEvent, TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import { refreshTasks } from '#tasks/refresh.ts'
import { touch } from '#tasks/touch.ts'
import { ownerActor } from '#titan/actors.ts'
import { applyAttachment } from './session-attachments.ts'
import type { CardWorkerInput, Reply } from './model.ts'

export function applyDispatchProposal({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): boolean {
  if (event.type === 'titan.dispatch-proposed') {
    state.dispatchProposals = [
      ...(state.dispatchProposals ?? []).filter(p => p.token !== event.data.token),
      structuredClone(event.data),
    ]

    return true
  }

  if (event.type === 'titan.dispatch-progress') {
    const proposal = state.dispatchProposals?.find(p => p.token === event.data.token)

    if (proposal) {
      proposal.status = event.data.status
      proposal.error = event.data.error
    }

    return true
  }

  if (event.type === 'titan.dispatch-resolved') {
    state.dispatchProposals = (state.dispatchProposals ?? [])
      .filter(p => p.token !== event.data.token)

    return true
  }

  return false
}

export function applyLaunch({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): boolean {
  if (event.type === 'task.launched' || event.type === 'task.copy') {
    const card = state.cards[event.cardId]

    if (card) {
      if (event.type === 'task.copy') {
        card.copy = structuredClone(event.data.after)
      } else {
        card.launch = structuredClone(event.data)
        const session = card.sessionIds?.[0] && state.sessions?.[card.sessionIds[0]]

        if (session) {
          session.launch = structuredClone(event.data)
        }
      }

      touch({
        card,
        event,
      })
    }

    return true
  }

  return false
}

export function applySessionMove({
  state,
  event,
}: {
  state: TitanState
  event: TitanEvent
}): boolean {
  const card = state.cards[event.cardId]

  if (event.type === 'task.session') {
    const attached = applyAttachment({
      state,
      event,
    })

    if (!attached) {
      return true
    }

    for (const id of [
      event.data.before,
      event.data.after,
    ]) {
      const task = id && state.cards[id]

      if (task) {
        task.steeringGeneration = event.seq
      }
    }

    if (event.undoes) {
      state.undone[event.undoes] = event.id
    }

    refreshTasks({
      state,
      ids: [
        event.cardId,
        event.data.before,
        event.data.after,
      ],
    })

    if (card && event.data.before !== card.id) {
      touch({
        card,
        event,
      })
    }

    return true
  }

  return false
}

function leftQueue({
  worker,
  previous,
  event,
}: {
  worker?: CardWorkerInput
  previous?: Reply
  event: TitanEvent
}): Pick<Reply, 'sentAt' | 'sentSeq'> | undefined {
  if (!worker?.afterTurn) {
    return previous
  }

  if (!worker.session) {
    return undefined
  }

  return previous?.worker?.session ? previous : {
    sentAt: event.at,
    sentSeq: event.seq,
  }
}

export function applyReplyReceipt({
  card,
  event,
}: {
  state: TitanState
  card: Card
  event: Extract<TitanEvent, { type: 'card.replied' }>
}): void {
  const previous = card.replies?.find(r => r.id === event.data.reply)
  const taskMessage = event.data.taskMessage || previous?.route
  const resumes = event.data.resumes ?? previous?.resumes
  const reply: Reply = {
    id: event.data.reply,
    state: event.data.state,
    updatedSeq: event.seq,
    turnStartedAt: card.turnStartedAt,
    ...(resumes !== undefined ? { resumes } : {}),
    ...(taskMessage ? { route: event.data.route } : {}),
  }

  const worker = event.data.worker ?? previous?.worker

  if (worker) {
    reply.worker = worker
    reply.text = event.data.text ?? previous?.text
    reply.fromOwner = previous ? previous.fromOwner : ownerActor({ actor: event.actor })
  }

  if (event.data.detail) {
    reply.detail = event.data.detail
  }

  const received = event.data.received ?? previous?.received

  if (received) {
    reply.received = received
  }

  if (event.data.accepted || previous?.accepted) {
    reply.accepted = true
    reply.text = event.data.text ?? previous?.text
    reply.context = event.data.context ?? previous?.context
  }

  const sent = leftQueue({
    worker,
    previous,
    event,
  })

  if (sent?.sentAt) {
    reply.sentAt = sent.sentAt

    if (sent.sentSeq !== undefined) {
      reply.sentSeq = sent.sentSeq
    }
  }

  const returnsToQueue = reply.state === 'failed' && !reply.received && worker && sent?.sentAt
  const kept = returnsToQueue ? {
    id: reply.id,
    state: 'queued' as const,
    updatedSeq: event.seq,
    turnStartedAt: reply.turnStartedAt,
    text: reply.text,
    fromOwner: reply.fromOwner,
    worker: {
      agent: worker.agent,
      once: worker.once,
      afterTurn: true,
    },
  } : reply

  if (returnsToQueue) {
    card.messageQueue ??= {}
    card.messageQueue.held ??= {
      reason: event.data.detail === 'stopped' ? 'stopped' : 'failed',
      at: event.at,
    }
  }

  if (event.data.state === 'queued' && event.data.text && !event.data.control
    && (event.data.answersTitan || card.needsYou?.audience !== 'owner')) {
    card.needsYou = null
  }

  const replies = card.replies ?? []
  card.replies = replies.some(r => r.id === reply.id)
    ? replies.map(r => (r.id === reply.id ? kept : r))
    : [
      ...replies,
      kept,
    ]
}
