import type { TitanState, Decision } from '#store/model.ts'
import { base, type Meta } from '#cli/command-meta.ts'
import { findCard } from '#tasks/push-rules.ts'
import { decided } from '#store/decision.ts'
import { ownerActor, TITAN_ACTOR } from '#titan/actors.ts'
import { TitanError } from '#store/errors.ts'
import { isManagedTask } from '#tasks/select.ts'
import type { Outcome } from './model.ts'

export function refuseOutcomeFrom({ actor }: { actor: string }): void {
  const decider = actor === TITAN_ACTOR || ownerActor({ actor })

  if (!decider) {
    throw new TitanError({
      message: 'only Titan or the owner sets a task outcome; report it in worker.log instead',
      code: 'FORBIDDEN',
    })
  }
}

export function decideOutcome(
  {
    state,
    ref,
    outcome,
    meta,
  }: {
    state: TitanState
    ref: string
    outcome: Outcome | null
    meta: Meta
  },
): Decision {
  refuseOutcomeFrom({ actor: meta.actor })
  const card = findCard({
    state,
    ref,
  })

  if (isManagedTask({ card })) {
    throw new TitanError({
      message: 'Choose a work task for the outcome',
      code: 'VALIDATION_ERROR',
    })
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
      type: 'card.outcome',
      data: {
        before: card.outcome ?? null,
        after: outcome,
        card: {
          title: card.title,
          workspace: card.workspace,
          tags: card.tags,
          links: card.links,
        },
      },
    },
  })
}
