import { requireHandoffAvailable } from '#workers/handoff-checkout.ts'
import { mayRun } from '#pauses/gate.ts'
import { copySettling } from '#projects/copy-lease.ts'
import { compactCommand } from '#agents/compaction/state.ts'
import { resolveSkillReferences } from '#chat/skill-invocation.ts'
import { notificationReceipt } from './inbox-notice.ts'
import { steeringHeld } from './steering.ts'
import { notifySteering } from './inbox-delivery.ts'
import { enqueueSteering } from './inbox.ts'
import { mentionContext } from '#chat/mentions.ts'
import type { Meta } from '#cli/command-meta.ts'
import { findCard } from '#tasks/push-rules.ts'
import { decideReply } from './reply-rules.ts'
import { deliver, routeName } from './reply-delivery.ts'
import { TitanError } from '#store/errors.ts'
import type { ReplyState } from '#workers/model.ts'
import { queueCardInput } from '#workers/card-input.ts'
import { accountTakenFrom, workerAgent } from '#titan/agent-to-run.ts'
import { titanDispatch } from '#accounts/titan-dispatch.ts'
import { loadTitan } from '#store/store.ts'
import { KEY_LABEL, inputReason, type Key } from '#agents/controls.ts'
import { replyRoute } from './reply-route.ts'
import type { Delivery } from '#hooks/terminal.ts'
import { withWriter } from '#store/writer.ts'
import { drainSpool } from '#hooks/ingest.ts'
import { isManagedTask } from '#tasks/select.ts'
import { ownerActor, triesAtOnce } from '#titan/actors.ts'
import { changePause } from '#pauses/change.ts'
import { agentRequest } from '#cli/request-context.ts'
import { tryAccount } from '#accounts/account-waits.ts'

export interface ReplyRequest {
  card: string
  expectedSession?: string
  text: string
  key?: Key
  // One more Enter after the text, for a command the harness may ask to confirm.
  confirm?: boolean
  control?: boolean
  // Idempotency key: a retry with the same id never sends twice unless the
  // earlier send failed outright.
  id?: string
  actor?: string
  // A setting an Othrys-hosted agent takes directly, in place of typed text.
  setting?: {
    name: string
    value: string
  }
  taskMessage?: boolean
  reason?: string
  steering?: string
}

export interface ReplyReceipt {
  card: string
  reply: string
  state: ReplyState
  sent: boolean
  detail?: string
  // Set when the send ran but its outcome could not be written; the Titan still
  // shows the reply as queued.
  recordError?: string
}

function invalid({
  message,
  help = [],
}: {
  message: string
  help?: string[]
}): TitanError {
  return new TitanError({
    message,
    code: 'VALIDATION_ERROR',
    help,
  })
}

const NATIVE_COMMAND = /^\/[a-zA-Z][\w:-]*(?:\s|$)/

// A worker whose account the owner took off the list goes on elsewhere with its next message; a running turn is never cut for it.
async function sendToAllowedAccount({
  titanId,
  request,
  meta,
}: {
  titanId: string
  request: ReplyRequest
  meta: Meta
}): Promise<ReplyReceipt | undefined> {
  const { state } = loadTitan({ titanId })
  const card = findCard({
    state,
    ref: request.card,
  })
  const working = (card.sessionActivity ?? card.activity) === 'working'
  const controls = request.control || request.key || request.setting
    || NATIVE_COMMAND.test(request.text.trimStart())
  const forAnotherSession = request.expectedSession !== undefined
    && request.expectedSession !== card.sessionIds?.[0]
  const effective = titanDispatch({ state })
  const moves = card.agent?.host === 'othrys' && !working && !controls && !forAnotherSession
    && accountTakenFrom({
      card,
      effective,
    }) !== undefined

  if (!moves) {
    return undefined
  }

  const {
    reply,
    state: receipt,
  } = await queueCardInput({
    titanId,
    task: card.id,
    text: request.text,
    pick: workerAgent({
      card,
      effective,
    })!,
    meta: {
      ...meta,
      id: request.id,
    },
  })

  return {
    card: card.id,
    reply,
    state: receipt,
    sent: false,
  }
}

export async function sendReply({
  titanId,
  request,
}: {
  titanId: string
  request: ReplyRequest
}): Promise<ReplyReceipt> {
  if (request.text.trim() === '') {
    throw invalid({ message: 'reply text is empty' })
  }

  const meta = (): Meta => ({
    at: new Date().toISOString(),
    actor: request.actor ?? 'cli',
    ...(request.reason ? { reason: request.reason } : {}),
  })

  const moved = await sendToAllowedAccount({
    titanId,
    request,
    meta: meta(),
  })

  if (moved) {
    return moved
  }

  const queued = await withWriter({
    titanId,
    fn: ({ writer }) => {
      drainSpool({ writer })
      const card = findCard({
        state: writer.state,
        ref: request.card,
      })

      requireHandoffAvailable({
        titanId,
        task: card.id,
      })

      if (request.expectedSession && card.sessionIds?.[0] !== request.expectedSession) {
        throw new TitanError({
          message: 'the attached agent changed before the brief could be sent',
          code: 'SESSION_CONFLICT',
        })
      }

      const reply = request.id ?? `r${writer.state.seq + 1}`
      const known = card.replies?.find(receipt => receipt.id === reply)

      if (known && known.state !== 'failed') {
        return {
          card: card.id,
          reply,
          state: known.state,
          resend: false,
        }
      }

      const actor = request.actor ?? 'cli'

      if (card.pause && !agentRequest() && ownerActor({ actor }) && !actor.startsWith('agent:')) {
        changePause({
          writer,
          scope: { task: card.id },
          resume: true,
          meta: {
            ...meta(),
            id: `${reply}:resume`,
          },
        })
      }

      const found = replyRoute({ card })

      if ('reason' in found) {
        throw new TitanError({
          message: `card ${card.id} has no reply route: ${found.reason}`,
          code: 'NO_ROUTE',
        })
      }

      const route = 'route' in found ? found.route : undefined
      const routeDetail = 'reason' in found ? found.reason : undefined

      const key = request.key
      const unpressable = key && route && inputReason({
        kind: route.kind,
        input: { key },
      })

      if (unpressable) {
        throw new TitanError({
          message: `card ${card.id} cannot take ${KEY_LABEL[key!]}: ${unpressable}`,
          code: 'NO_ROUTE',
        })
      }

      const entered = resolveSkillReferences({
        text: request.text,
        provider: card.agent?.provider,
      })
      const nativeCommand = NATIVE_COMMAND.test(entered.trimStart())
      const control = Boolean(request.control || request.key || request.setting || nativeCommand)
      const text = entered
      const context = !request.control && !request.key
        ? mentionContext({
          state: writer.state,
          text: request.text,
        }) : ''

      // A retry after a failed send queues again, so every attempt has its own receipts.
      const ordinary = !control && !request.taskMessage
      const resumes = ordinary && !steeringHeld({ card })
      const data = {
        reply,
        resumes,
        state: 'queued' as const,
        route: route ? routeName({ route }) : 'none',
        text,
        ...(context ? { context } : {}),
        ...(request.taskMessage ? { taskMessage: true } : {}),
        ...(control ? { control: true } : {}),
      }

      const instruction = [
        entered,
        context,
      ].filter(Boolean).join('\n\n')
      const nativeCompact = route?.kind === 'othrys' && compactCommand({ text: instruction })
      const steering = !nativeCompact && !isManagedTask({ card })
        && !control
        ? reply : undefined

      if (steering) {
        enqueueSteering({
          writer,
          ref: card.id,
          id: steering,
          text: instruction,
          source: request.actor ?? 'cli',
          reply,
          meta: meta(),
        })
      }

      const decision = decideReply({
        state: writer.state,
        ref: card.id,
        data,
        meta: meta(),
      })

      if ('event' in decision) {
        writer.append({ event: decision.event })
      }

      const asked = triesAtOnce({ actor }) && route?.kind === 'othrys' && mayRun({
        state: writer.state,
        card: writer.state.cards[card.id],
        account: null,
      })

      if (asked) {
        tryAccount({
          account: card.agent?.account,
          model: card.settings?.model,
          titanId,
          task: card.id,
          inputs: [reply],
        })
      }

      return {
        card: card.id,
        reply,
        state: 'queued' as ReplyState,
        route,
        routeDetail,
        resend: true,
        control,
        steering,
        notificationAttempt: `initial:${reply}:${writer.state.seq}`,
        resumes,
        text: instruction,
      }
    },
  })

  if (!queued.resend) {
    return {
      card: queued.card,
      reply: queued.reply,
      state: queued.state,
      sent: false,
    }
  }

  if (queued.steering && copySettling({
    titanId,
    task: queued.card,
  })) {
    return {
      card: queued.card,
      reply: queued.reply,
      state: 'queued',
      sent: false,
    }
  }

  // Sent outside a write: a send can take a while and must not hold up other writes.
  const {
    card,
    reply,
    route,
  } = queued
  let outcome: Delivery

  if (!route) {
    outcome = {
      state: 'failed',
      detail: `no reply route: ${queued.routeDetail}`,
    }
  } else if (queued.steering && route.kind !== 'othrys') {
    const notice = await notifySteering({
      titanId,
      card,
      message: queued.steering,
      attempt: queued.notificationAttempt,
    })
    outcome = {
      state: notificationReceipt(notice),
      detail: notice.detail,
    }
  } else {
    outcome = await deliver({
      titanId,
      card,
      reply,
      route,
      request: {
        ...request,
        text: queued.text ?? request.text,
        steering: queued.steering,
      },
    })
  }

  const receipt = {
    card,
    reply,
    sent: true,
    ...outcome,
  }

  try {
    await withWriter({
      titanId,
      fn: ({ writer }) => {
        drainSpool({ writer })
        const data = {
          reply,
          route: route ? routeName({ route }) : 'none',
          ...outcome,
          resumes: queued.resumes,
          ...(queued.control ? { control: true } : {}),
          ...(request.taskMessage ? { taskMessage: true } : {}),
        }
        const decision = decideReply({
          state: writer.state,
          ref: card,
          data,
          meta: meta(),
        })

        if ('event' in decision) {
          writer.append({ event: decision.event })
        }
      },
    })
  } catch (error) {
    return {
      ...receipt,
      recordError: (error as Error).message,
    }
  }

  return receipt
}
