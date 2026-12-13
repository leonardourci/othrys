import { log } from '#core/diagnostics.ts'
import { nativeHome } from '#core/native-home.ts'
import type { TitanState } from '#core/model.ts'
import { loadTitan } from '#core/store.ts'
import { withWriter } from '#core/writer.ts'
import { EVENT_VERSION } from '#store/events.ts'
import { openAsks } from '#tasks/ask-state.ts'
import type { Card } from '#tasks/model.ts'
import { ownerGates } from '#tasks/owner-gates.ts'
import { taskDone } from '#tasks/select.ts'
import { agentActivity } from './activity.ts'
import { activeCompaction } from '#workers/compaction/state.ts'
import type { SteeringMessage } from './model.ts'
import { pendingPermissions } from './permission-rules.ts'
import { sendReply } from './reply.ts'
import { sameClaim, steeringClaim } from './steering.ts'
import { foldWorkerLog } from './worker-log.ts'

const REPLY_GRACE_MS = 120_000

const reminderId = ({ request }: { request: SteeringMessage }) => `chase:${request.id}`

const reminderText = ({ id }: { id: string }) =>
  `Request ${id} still has no reply. If you have the answer, append one line to your worker.log: reply: ${id} <your answer>. If you cannot answer, say why in that line. Do not redo work or repeat side effects; only report.`

function parked({
  card,
  request,
}: {
  card: Card
  request: SteeringMessage
}): boolean {
  const paused = card.hidden || card.hold || card.wait || card.queue || taskDone({ card })
  const latest = card.workerLog?.latest
  const declaredWait = latest?.code === 'waiting' && latest.at >= request.at
  const waiting = declaredWait || activeCompaction({ card })
  const asked = openAsks({ card }).length || ownerGates({ card }).length
    || pendingPermissions({ card }).length

  return Boolean(paused || waiting || asked)
}

type Step = { chase: true } | { unanswered: string } | { turnEndedAt: string } | undefined

export interface SavedTurn {
  at: string
  activity?: string
}

function savedSessionTurns({
  card,
  session,
}: {
  card: string
  session: string
}): SavedTurn[] {
  const dir = nativeHome().files.locateTask({ task: card })?.dir
  const entries = dir ? nativeHome().activityLog({ dir }).entries : []

  return entries.flatMap(entry => {
    const saved = entry.sessions[session]

    return saved ? [
      {
        at: entry.at,
        activity: saved.sessionActivity ?? saved.activity,
      },
    ] : []
  })
}

export function nextStep({
  state,
  card,
  request,
  turns,
}: {
  state: TitanState
  card: Card
  request: SteeringMessage
  turns({ session }: { session: string }): SavedTurn[]
}): Step {
  const reminder = card.steering?.find(message => message.id === reminderId({ request }))
  const claim = steeringClaim({ card })
  const session = claim ? state.sessions?.[claim.session] : undefined
  const current = session?.sessionActivity ?? session?.activity ?? card.activity

  if (current === 'interrupted') {
    return undefined
  }

  const watched = reminder ?? request
  const receipt = request.ack

  if (receipt && !sameClaim({
    current: claim,
    claim: receipt.claim,
  })) {
    return { unanswered: 'the worker that read it no longer holds the task' }
  }

  if (request.awaiting?.chased && !reminder) {
    return { chase: true }
  }

  const undeliverable = watched.recovery?.some(attempt => attempt.result === 'exhausted')

  if (undeliverable && !watched.ack) {
    return { unanswered: reminder ? 'the reminder was never read' : 'the request was never read' }
  }

  if (!watched.ack || !claim) {
    return undefined
  }

  const activity = agentActivity({
    card,
    cards: state.cards,
    sessions: state.sessions,
  })
  const ends = turns({ session: claim.session }).filter(turn => turn.at >= watched.at
    && (turn.activity === 'finished' || turn.activity === 'ended'))
  const receiptAt = watched.ack.at
  const afterReceipt = ends.find(turn => turn.at >= receiptAt)
  const endedBeforeReceipt = activity === 'working' ? undefined : ends.at(-1)
  const ended = afterReceipt ?? endedBeforeReceipt

  return ended ? { turnEndedAt: ended.at } : undefined
}

export function createPendingReplies({ titanId }: { titanId: string }) {
  const record = async ({
    card,
    request,
    now,
    deliveryError,
  }: {
    card: string
    request: string
    now: number
    deliveryError?: string
  }) => await withWriter({
    titanId,
    fn: ({ writer }) => {
      if (!writer.state.cards[card]) {
        return false
      }

      let moreWorkerReports = true

      while (moreWorkerReports) {
        moreWorkerReports = foldWorkerLog({
          writer,
          task: card,
        })
      }

      const current = writer.state.cards[card]
      const message = current?.steering?.find(message => message.id === request)

      if (!current || !message?.awaiting || message.stopped
        || message.awaiting.resolved || message.awaiting.unanswered
        || parked({
          card: current,
          request: message,
        })) {
        return false
      }

      const step = nextStep({
        state: writer.state,
        card: current,
        request: message,
        turns: ({ session }) => savedSessionTurns({
          card,
          session,
        }),
      })

      if (!step || ('turnEndedAt' in step && now - Date.parse(step.turnEndedAt) < REPLY_GRACE_MS)) {
        return false
      }

      let detail: string | undefined

      if ('unanswered' in step) {
        detail = step.unanswered
      } else if ('turnEndedAt' in step && message.awaiting.chased) {
        detail = 'the reminder\'s turn ended without one'
      } else if ('chase' in step) {
        detail = deliveryError
      }

      const change = detail === undefined ? {
        type: 'task.steering.chased' as const,
        data: { message: request },
      } : {
        type: 'task.steering.unanswered' as const,
        data: {
          message: request,
          detail,
        },
      }
      const id = `${change.type}:${card}:${request}`

      if (Object.hasOwn(
        writer.state.eventIds,
        id,
      )) {
        return detail === undefined
      }

      writer.append({
        event: {
          v: EVENT_VERSION,
          seq: writer.state.seq + 1,
          id,
          at: new Date().toISOString(),
          actor: 'othrys',
          cardId: card,
          ...change,
        },
      })

      return detail === undefined
    },
  })

  const follow = async ({
    card,
    request,
    now,
  }: {
    card: string
    request: SteeringMessage
    now: number
  }) => {
    const stillOwed = await record({
      card,
      request: request.id,
      now,
    })

    if (!stillOwed) {
      return
    }

    try {
      await sendReply({
        titanId,
        request: {
          card,
          id: reminderId({ request }),
          text: reminderText({ id: request.id }),
          actor: 'othrys',
        },
      })
    } catch (error) {
      log({
        level: 'warn',
        operation: 'reply reminder',
        titanId,
        taskId: card,
        error,
      })
      const message = error instanceof Error ? error.message : String(error)
      await record({
        card,
        request: request.id,
        now,
        deliveryError: `the reminder could not be sent: ${message}`,
      })
    }
  }

  return async ({ now }: { now: number }) => {
    for (const card of Object.values(loadTitan({ titanId }).state.cards)) {
      for (const request of card.steering ?? []) {
        const { awaiting } = request

        if (awaiting && !awaiting.resolved && !awaiting.unanswered && !request.stopped) {
          await follow({
            card: card.id,
            request,
            now,
          })
        }
      }
    }
  }
}
