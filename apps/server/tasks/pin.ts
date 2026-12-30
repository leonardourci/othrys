import type { TitanState, Decision } from '#store/model.ts'
import { base, type Meta } from '#cli/command-meta.ts'
import { decided } from '#store/decision.ts'
import { TitanError } from '#store/errors.ts'
import type { PushFields } from './model.ts'
import { findCard } from './push-rules.ts'
import { isManagedTask } from './select.ts'

export function pinTask({
  state,
  ref,
  pinned,
  meta,
}: {
  state: TitanState
  ref: string
  pinned: boolean
  meta: Meta
}): Decision {
  const card = findCard({
    state,
    ref,
  })

  if (isManagedTask({ card })) {
    throw new TitanError({
      message: 'choose a task',
      code: 'VALIDATION_ERROR',
    })
  }

  const returnsToBoard = pinned && card.hidden === true

  if (Boolean(card.pinned) === pinned && !returnsToBoard) {
    return { skipped: 'unchanged' }
  }

  const after: PushFields = { pinned: pinned || null }
  const before: PushFields = { pinned: card.pinned ?? null }

  if (returnsToBoard) {
    after.hidden = false
    before.hidden = true
  }

  return decided({
    state,
    meta,
    event: {
      ...base({
        state,
        meta,
        cardId: card.id,
      }),
      type: 'task.edited',
      data: {
        key: card.key,
        ...after,
        before,
      },
    },
  })
}
