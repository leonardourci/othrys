import { titansDir } from '#store/home-migration.ts'
import { attachedImages } from '#chat/images.ts'
import { acknowledgeSteering, recordSteeringAttempt } from './inbox.ts'
import { activeCompaction } from '#agents/compaction/state.ts'
import { pendingSteering, steeringClaim, sameClaim, steeringWorkerIdentity, steeringHeld } from './steering.ts'
import { steeringNotice } from './inbox-notice.ts'
import { decideReply } from './reply-rules.ts'
import { applyDecision } from '#store/decision.ts'
import { createHash, randomUUID } from 'node:crypto'
import { TitanError } from '#store/errors.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Card } from '#tasks/model.ts'
import { sessionId } from '#workers/session-attachments.ts'
import type { Live } from '#workers/hosting/host-types.ts'
import type { Writer } from '#store/writer.ts'
import { sessionCommand } from '#workers/session-seam.ts'

function keyForSteering({
  card,
  ids,
}: {
  card: Card
  ids: string[]
}): string {
  return createHash('sha256').update(JSON.stringify([
    card.agent?.sessionId,
    ids,
  ]))
    .digest('hex')
}

// A worker's steering inbox reaching its session: the doorbell with the words or the IDs, and marking read what it took.
export function createSteeringDelivery({
  titanId,
  at,
  write,
  note,
}: {
  titanId: string
  at(): string
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
  note({ fn }: { fn: ({ writer }: { writer: Writer }) => void }): void
}) {
  const pendingSteeringIds = ({
    card,
    key,
    generation,
    ids,
  }: {
    card?: Card
    key: string
    generation?: number
    ids: string[]
  }) => {
    if (!card?.agent || sessionId({ agent: card.agent }) !== key
      || card.steeringGeneration !== generation || steeringHeld({ card })) {
      return []
    }

    return (card.steering ?? []).filter(message =>
      !message.ack && !message.stopped && ids.includes(message.id))
      .map(message => message.id)
  }

  const inboxNotice = ({
    card,
    ids,
  }: {
    card: Card
    ids: string[]
  }) => {
    const claim = steeringClaim({ card })

    if (!claim) {
      throw new TitanError({
        code: 'STALE_CLAIM',
        message: 'The task no longer has an active inbox assignment',
      })
    }

    const messages = (card.steering ?? []).filter(message => ids.includes(message.id))
    const images = messages.flatMap(message => attachedImages({
      text: message.text,
      root: titansDir(),
    }))

    return [
      steeringNotice({
        task: card.id,
        titanId,
        ids,
        claim,
      }),
      ...new Set(images.map(path => `[image: ${path}]`)),
    ].join('\n')
  }

  const unnotifiedSteering = ({
    card,
    entry,
    message: ref,
    attempt,
  }: {
    card: Card
    entry?: Live
    message?: string
    attempt?: string
  }) => {
    const sameOpening = entry?.task === card.id && entry.generation === card.steeringGeneration
    const order = card.steering?.find(message => message.id === ref)?.order

    return [...(card.steering ?? [])].sort((
      a,
      b,
    ) => Number(b.id === card.compaction?.priority)
            - Number(a.id === card.compaction?.priority)).filter(message => {
      if (message.ack || message.stopped) {
        return false
      }

      const waits = !sameOpening || !entry.steering.has(message.id)

      if (attempt) {
        const alreadyAttempted = message.attempts.some(known => known.id === attempt)
        const waitsBefore = waits && order !== undefined && message.order < order

        return message.id === ref ? !alreadyAttempted : waitsBefore
      }

      return waits
    })
  }

  // The worker took instructions that carried their words, so they count as read for it, oldest first.
  const markRead = ({
    card: ref,
    ids,
    taken,
  }: {
    card: string
    ids: string[]
    // When the agent's harness took them, by its own record.
    taken?: string
  }) => note({
    fn: ({ writer }) => {
      const card = writer.state.cards[ref]
      const claim = card && steeringClaim({ card })

      if (!card || !claim) {
        return
      }

      const worker = `worker:${card.id}`

      for (const message of pendingSteering({ card }).filter(message => ids.includes(message.id))) {
        acknowledgeSteering({
          derived: true,
          writer,
          ref: card.id,
          id: message.id,
          ack: {
            at: taken ?? at(),
            actor: worker,
            claim,
            outcome: 'read',
          },
          meta: {
            actor: worker,
            at: at(),
          },
          worker: steeringWorkerIdentity({
            state: writer.state,
            card,
          }),
        })
        const waited = card.replies?.some(reply => reply.id === message.reply && reply.state === 'queued')

        if (waited) {
          applyDecision({
            writer,
            decision: decideReply({
              state: writer.state,
              ref: card.id,
              data: {
                reply: message.reply!,
                state: 'delivered',
                route: 'othrys',
              },
              meta: {
                actor: 'othrys',
                at: at(),
              },
            }),
          })
        }
      }
    },
  })

  const ringSteering = async ({
    card,
    entry,
    message: ref,
    attempt,
  }: {
    card: Card
    entry: Live
    message?: string
    attempt?: string
  }) => {
    if (card.id === TITAN_CARD
      || steeringHeld({ card }) || activeCompaction({ card })) {
      return
    }

    const claim = steeringClaim({ card })

    if (!claim) {
      return
    }

    const messages = unnotifiedSteering({
      card,
      entry,
      message: ref,
      attempt,
    })

    if (!messages.length) {
      return
    }

    const ids = messages.map(message => message.id)

    for (const id of ids) {
      entry.steering.add(id)
    }

    // Messages the worker cannot have heard yet go in as their words; a repeat only names their IDs.
    sessionCommand({
      entry,
      command: {
        kind: 'send',
        input: {
          id: `steering:${keyForSteering({
            card,
            ids,
          })}`,
          text: '',
          steeringIds: ids,
          inline: messages.every(({ attempts }) => !attempts.length || attempts.at(-1)?.result === 'failed'),
        },
      },
    })
    await write({
      fn: ({ writer }) => {
        const current = writer.state.cards[card.id]

        if (!current || !sameClaim({
          current: steeringClaim({ card: current }),
          claim,
        })) {
          return
        }

        for (const message of messages) {
          if (current.steering?.find(stored => stored.id === message.id)?.ack) {
            continue
          }

          recordSteeringAttempt({
            writer,
            ref: card.id,
            id: message.id,
            attempt: {
              id: message.id === ref && attempt ? attempt : randomUUID(),
              claim,
              at: at(),
              actor: 'othrys',
              result: 'delivered',
            },
            meta: {
              actor: 'othrys',
              at: at(),
            },
          })
        }
      },
    })
  }

  return {
    pendingSteeringIds,
    inboxNotice,
    unnotifiedSteering,
    markRead,
    ringSteering,
  }
}
