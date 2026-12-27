import { requireWorkerInPolis } from '#poleis/poleis.service.ts'
import { mayRun } from '#pauses/gate.ts'
import { requireHandoffAvailable } from '#workers/handoff-checkout.ts'
import { copySettling, requireCopyAvailable } from '#projects/copy-lease.ts'
import { randomUUID } from 'node:crypto'
import { enqueueSteering } from './inbox.ts'
import type { AgentRef } from '#workers/model.ts'
import type { InputReceipt } from '#agents/provider.ts'
import { decideReply } from './reply-rules.ts'
import { INTERRUPTED, sessionId, withoutInterrupted } from '#workers/session-attachments.ts'
import { loadTitan } from '#store/store.ts'
import type { createSteeringDelivery } from './steering-delivery.ts'
import type { createCompactionControl } from '#agents/compaction/control.ts'
import { compactCommand } from '#agents/compaction/state.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { deliveringMessage } from '#routine-helper/leases.ts'
import type { Card } from '#tasks/model.ts'
import { decidePush } from '#tasks/push.ts'
import { TitanError } from '#store/errors.ts'
import { applyDecision } from '#store/decision.ts'
import type { Live } from '#workers/hosting/host-types.ts'
import type { Writer } from '#store/writer.ts'
import { sessionCommand } from '#workers/session-seam.ts'
import { wasInterrupted } from '#workers/activity.ts'

// A message reaching a hosted agent: persisted steering or a direct input, and the direct reply settled on the provider's receipt.
export function createHostedDelivery({
  titanId,
  fenced,
  live,
  at,
  write,
  note,
  hosted,
  folderOf,
  record,
  holdCompact,
  open,
  ringSteering,
  unnotifiedSteering,
}: {
  titanId: string
  fenced(): boolean
  live: Map<string, Live>
  at(): string
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
  note({ fn }: { fn: ({ writer }: { writer: Writer }) => void }): void
  hosted({
    writer,
    ref,
  }: {
    writer: Writer
    ref: string
  }): Card & { agent: AgentRef }
  folderOf({ card }: { card: Card & { agent: AgentRef } }): string
  record({
    writer,
    agent,
    input,
    actor,
    eventId,
  }: {
    writer: Writer
    agent: AgentRef
    input: Record<string, unknown>
    actor: string
    eventId?: string
  }): void
  holdCompact: ReturnType<typeof createCompactionControl>['holdCompact']
  open({ card }: { card: Card & { agent: AgentRef } }): Live
  ringSteering: ReturnType<typeof createSteeringDelivery>['ringSteering']
  unnotifiedSteering: ReturnType<typeof createSteeringDelivery>['unnotifiedSteering']
}) {
  // A direct input's reply moves on from queued only on what the provider says about it.
  const directReply = ({
    card,
    inputId,
    state,
    detail,
    received,
    backInLine = false,
  }: {
    card: string
    inputId: string
    state: 'delivered' | 'failed' | 'delivery_unknown'
    backInLine?: boolean
    detail?: string
    received?: string
  }) => note({
    fn: ({ writer }) => {
      const reply = writer.state.cards[card]?.replies?.find(item => item.id === inputId)

      if (!reply || reply.state !== 'queued') {
        return
      }

      const data: Parameters<typeof decideReply>[0]['data'] = {
        reply: inputId,
        state,
        route: 'othrys',
      }

      const paused = !mayRun({
        state: writer.state,
        card: writer.state.cards[card],
        account: null,
      })

      if (state === 'failed' && reply.worker && (backInLine || paused)) {
        data.state = 'queued'
        data.worker = { agent: reply.worker.agent }
      }

      if (detail) {
        data.detail = detail
      }

      if (received) {
        data.received = received
      }

      applyDecision({
        writer,
        decision: decideReply({
          state: writer.state,
          ref: card,
          data,
          meta: {
            at: at(),
            actor: 'othrys',
          },
        }),
      })
    },
  })

  const settleDirect = ({
    entry,
    inputId,
    phase,
    taken,
    stopped,
    error,
  }: {
    entry: Live
    inputId: string
    phase: InputReceipt['phase']
    taken?: string
    stopped?: true
    error?: string
  }) => {
    const pending = entry.pendingDirect.get(inputId)

    if (!pending) {
      return
    }

    if (phase === 'taken') {
      pending.taken = true

      return
    }

    // A carried message opens the next turn, which confirms it then.
    if (phase !== 'confirmed' && phase !== 'settled' && phase !== 'refused') {
      return
    }

    entry.pendingDirect.delete(inputId)

    if (phase === 'refused') {
      directReply({
        card: pending.card,
        inputId,
        state: 'failed',
        detail: stopped ? 'stopped' : error ?? 'the agent refused this message; nothing was delivered',
      })

      return
    }

    // Without the harness's own time, the receipt arrives when it took the input.
    const received = taken ?? at()
    directReply({
      card: pending.card,
      inputId,
      state: 'delivered',
      received,
    })
  }

  // eventId names the turn's working record, as a resumed turn's does.
  const send = async ({
    card: ref,
    text,
    original,
    actor,
    eventId,
    steering,
    attempt,
    direct,
    inputId,
    unlessInterrupted = false,
  }: {
    card: string
    text: string
    original?: string
    actor: string
    eventId?: string
    steering?: string
    attempt?: string
    direct?: boolean
    inputId?: string
    unlessInterrupted?: boolean
  }) => {
    if (attempt !== undefined && (!attempt.trim() || !steering)) {
      throw new TitanError({
        message: 'A notification attempt needs a persisted steering ID',
        code: 'VALIDATION_ERROR',
      })
    }

    const unfenced = !fenced()
    direct ||= compactCommand({ text })
    const card = await deliveringMessage.run(
      true,
      async () => await write({
        fn: ({ writer }) => {
          const card = hosted({
            writer,
            ref,
          })

          if (unlessInterrupted && wasInterrupted({ card })) {
            throw new TitanError({
              message: 'The agent was stopped before it got this message',
              code: 'CONFLICT',
            })
          }

          requireHandoffAvailable({
            titanId,
            task: card.id,
          })

          if (!live.has(sessionId({ agent: card.agent }))) {
            requireWorkerInPolis({
              titanId,
              state: writer.state,
              card,
            })
          }

          const settling = copySettling({
            titanId,
            task: card.id,
          })

          if (direct) {
            requireCopyAvailable({
              titanId,
              task: card.id,
            })
          }

          if (!direct && card.id !== TITAN_CARD) {
            if (steering) {
              if (!card.steering?.some(message => message.id === steering)) {
                throw new TitanError({
                  message: 'Steering message was not persisted',
                  code: 'VALIDATION_ERROR',
                })
              }
            } else {
              steering = inputId ?? randomUUID()
              enqueueSteering({
                writer,
                ref: card.id,
                id: steering,
                text,
                source: actor,
                meta: {
                  actor,
                  at: at(),
                },
              })
            }

            if (!mayRun({
              state: writer.state,
              card,
            }) || settling || unfenced) {
              return writer.state.cards[card.id] as Card & { agent: AgentRef }
            }

            const current = writer.state.cards[card.id]!
            const running = live.get(sessionId({ agent: card.agent }))
            const unread = unnotifiedSteering({
              card: current,
              entry: running,
              message: steering,
              attempt,
            }).length

            if (!unread) {
              return undefined
            }
          }

          if (!mayRun({
            state: writer.state,
            card,
          })) {
            return writer.state.cards[card.id] as Card & { agent: AgentRef }
          }

          if (!live.has(sessionId({ agent: card.agent }))) {
            folderOf({ card })
          }

          if (card.attention.some(a => a.key === INTERRUPTED)) {
            const attention = withoutInterrupted({ attention: card.attention })
            const meta = {
              at: at(),
              actor,
            }
            const input = { attention }
            const decision = decidePush({
              state: writer.state,
              key: card.key,
              input,
              meta,
            })
            applyDecision({
              writer,
              decision,
            })
          }

          record({
            writer,
            agent: card.agent,
            input: { activity: 'working' },
            actor,
            eventId,
          })

          return writer.state.cards[card.id] as Card & { agent: AgentRef }
        },
      }),
    )

    if (!card) {
      return
    }

    if (!mayRun({
      state: loadTitan({ titanId }).state,
      card,
    }) || (!direct && unfenced)) {
      return { deferred: true }
    }

    if (copySettling({
      titanId,
      task: card.id,
    })) {
      return {
        deferred: true,
        queued: true,
      }
    }

    if (await holdCompact({
      card,
      input: {
        id: steering ?? inputId ?? randomUUID(),
        text,
        original,
        actor,
        route: steering ? 'steering' : 'direct',
      },
    })) {
      return { queued: true }
    }

    const entry = open({ card })
    entry.activity = 'working'
    entry.sentAt = Date.now()

    if (direct || card.id === TITAN_CARD) {
      // KEEP: What already waits for the worker is older than this message, so it goes in first.
      const older = inputId ? ringSteering({
        card,
        entry,
      }) : undefined
      sessionCommand({
        entry,
        command: {
          kind: 'send',
          input: {
            text,
            original,
            id: inputId,
          },
        },
      })

      await older

      // Its reply stays queued until the provider confirms the agent got it.
      if (inputId && card.id !== TITAN_CARD) {
        entry.pendingDirect.set(
          inputId,
          {
            card: card.id,
            taken: false,
          },
        )

        return { pending: true }
      }
    } else {
      await ringSteering({
        card,
        entry,
        message: steering,
        attempt,
      })
    }
  }

  return {
    directReply,
    settleDirect,
    send,
  }
}
