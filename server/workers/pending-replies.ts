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

// The turn records already on disk, so neither a restart nor a later turn moves a request's due time.
function savedTurns({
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

  if (request.awaiting?.chased && !reminder) {
    return { chase: true }
  }

  const watched = reminder ?? request
  const undeliverable = watched.recovery?.some(attempt => attempt.result === 'exhausted')

  if (reminder && undeliverable) {
    return { unanswered: 'the reminder was never read' }
  }

  if (!watched.ack) {
    return undefined
  }

  const claim = steeringClaim({ card })

  if (!claim || !sameClaim({
    current: claim,
    claim: watched.ack.claim,
  })) {
    return { unanswered: 'the worker that read it no longer holds the task' }
  }

  const activity = agentActivity({
    card,
    cards: state.cards,
    sessions: state.sessions,
  })
  const session = state.sessions?.[claim.session]
  const current = session?.sessionActivity ?? session?.activity ?? card.activity

  // A turn the owner interrupted waits for the owner.
  if (current === 'interrupted') {
    return undefined
  }

  const ends = turns({ session: claim.session }).filter(turn => turn.at >= watched.at
    && (turn.activity === 'finished' || turn.activity === 'ended'))
  const afterRead = ends.find(turn => turn.at >= watched.ack!.at)
  // A receipt can be saved just after the turn that took the instruction ended.
  const beforeReceipt = activity === 'working' ? undefined : ends.at(-1)
  const ended = afterRead ?? beforeReceipt

  return ended ? { turnEndedAt: ended.at } : undefined
}

export function createPendingReplies({ titanId }: { titanId: string }) {
  const record = async ({
    card,
    request,
    change,
  }: {
    card: string
    request: string
    change: {
      type: 'task.steering.chased'
      data: { message: string }
    } | {
      type: 'task.steering.unanswered'
      data: {
        message: string
        detail: string
      }
    }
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

      const id = `${change.type}:${card}:${request}`

      if (Object.hasOwn(
        writer.state.eventIds,
        id,
      )) {
        return true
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

      return true
    },
  })

  const unanswered = async ({
    card,
    request,
    detail,
  }: {
    card: string
    request: string
    detail: string
  }) => await record({
    card,
    request,
    change: {
      type: 'task.steering.unanswered',
      data: {
        message: request,
        detail,
      },
    },
  })

  const chase = async ({
    card,
    request,
  }: {
    card: string
    request: SteeringMessage
  }) => {
    const stillOwed = await record({
      card,
      request: request.id,
      change: {
        type: 'task.steering.chased',
        data: { message: request.id },
      },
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
      await unanswered({
        card,
        request: request.id,
        detail: `the reminder could not be sent: ${(error as Error).message}`,
      })
    }
  }

  const follow = async ({
    card,
    request,
    now,
  }: {
    card: Card
    request: SteeringMessage
    now: number
  }) => {
    const step = parked({
      card,
      request,
    }) ? undefined : nextStep({
        state: loadTitan({ titanId }).state,
        card,
        request,
        turns: ({ session }) => savedTurns({
          card: card.id,
          session,
        }),
      })

    if (!step) {
      return
    }

    if ('unanswered' in step) {
      return await unanswered({
        card: card.id,
        request: request.id,
        detail: step.unanswered,
      })
    }

    if ('turnEndedAt' in step) {
      if (now - Date.parse(step.turnEndedAt) < REPLY_GRACE_MS) {
        return
      }

      if (request.awaiting?.chased) {
        return await unanswered({
          card: card.id,
          request: request.id,
          detail: 'the reminder\'s turn ended without one',
        })
      }
    }

    await chase({
      card: card.id,
      request,
    })
  }

  return async ({ now }: { now: number }) => {
    for (const card of Object.values(loadTitan({ titanId }).state.cards)) {
      for (const request of card.steering ?? []) {
        const { awaiting } = request

        if (awaiting && !awaiting.resolved && !awaiting.unanswered && !request.stopped) {
          await follow({
            card,
            request,
            now,
          })
        }
      }
    }
  }
}
