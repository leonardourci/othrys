import { inform } from '#core/command-notices.ts'
import type { Meta } from '#core/command-meta.ts'
import { findCard } from './push-rules.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_ACTOR, ownerActor } from '#core/actors.ts'
import type { TitanState } from '#core/model.ts'
import { TitanError } from '#store/errors.ts'
import type { Card } from './model.ts'
import { isManagedTask } from './select.ts'

export interface Blocker {
  reason: string
  clear: string
}

export function holdBlocker({
  task,
  reason,
}: {
  task: string
  reason: string
}): Blocker {
  return {
    reason: `held for discussion: ${reason}`,
    clear: `Discuss task ${task} in chat and release its hold when ready`,
  }
}

export function requireUnheld({ card }: { card: Card }): void {
  if (card.pause) {
    const blocker = holdBlocker({
      task: card.id,
      reason: card.pause.reason,
    })
    inform({
      task: card.id,
      reason: blocker.reason,
      clear: blocker.clear,
    })
  }
}

export function decideHold({
  state,
  ref,
  message,
  release,
  meta,
}: {
  state: TitanState
  ref: string
  message?: string
  release: boolean
  meta: Meta
}) {
  const card = findCard({
    state,
    ref,
  })

  if (isManagedTask({ card })) {
    throw new TitanError({
      message: 'hold a task card',
      code: 'VALIDATION_ERROR',
    })
  }

  if (!ownerActor({ actor: meta.actor }) && meta.actor !== TITAN_ACTOR) {
    inform({
      reason: 'Discussion hold changed by an agent',
      clear: 'Review the discussion hold for this task in the UI.',
      task: card.id,
    })
  }

  const reason = meta.reason?.trim() || `${release ? 'Release' : 'Discussion hold'} requested by ${meta.actor}`

  if (!meta.reason?.trim()) {
    inform({
      task: card.id,
      reason: 'No reason supplied; using the caller’s request',
      clear: `Describe the discussion hold for task ${card.id} in the UI.`,
    })
  }

  if (!release) {
    return titanEvent({
      state,
      meta,
      cardId: card.id,
      change: {
        type: 'task.held',
        data: { reason },
      },
    })
  }

  const source = state.titanMessages?.find(entry => entry.id === message)

  if (message && !source) {
    throw new TitanError({
      message: 'Owner message not found',
      code: 'NOT_FOUND',
    })
  }

  if (!card.pause) {
    return { skipped: 'unchanged' as const }
  }

  const recorded = source ? {
    id: source.id,
    text: source.text,
    at: source.at,
  } : {
    id: meta.id ?? `release:${state.seq + 1}`,
    text: reason,
    at: meta.at,
  }

  return titanEvent({
    state,
    meta,
    cardId: card.id,
    change: {
      type: 'task.released',
      data: {
        hold: card.pause.id,
        message: recorded,
        direct: true,
      },
    },
  })
}
