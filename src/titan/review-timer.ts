import { log } from '#app/diagnostics.ts'
import { TITAN_CARD } from './identity.ts'
import { titanEvent, othrysRunsTitan } from './titan.ts'
import { INTERRUPTED } from '#workers/session-attachments.ts'
import type { TitanState } from '#app/model.ts'
import type { HeartbeatRoute } from '#app/host-types.ts'
import { loadTitan } from '#app/store.ts'
import { withWriter } from '#app/writer.ts'
import { heartbeatDigest, inProgress, MINUTE_MS } from './review.ts'
import { seenAt } from '#workers/presence.ts'
import { fireReminders } from '#tasks/fire-reminders.ts'
import { readSettings } from '#settings/store.ts'
import { background } from '#app/background.ts'

const REVIEW_POLL_MS = 15_000
const HEARTBEAT_MAX_MS = 120 * MINUTE_MS
const HEARTBEAT_RULES = 'Heartbeat: Othrys built the digest below from the granted tasks in progress. Review each granted task the way main would on a heartbeat, using its records when the digest is not enough. Use routine when nothing needs Titan: the worker is still busy, an unchanged wait, or a chore your contract already covers, which you may do. Use owner when a task needs what only Titan or the owner can do: the finished result of requested work, work ready for review or merge, a decision only the owner can make, a real blocker or failure, a needed credential or login, a worker you cannot get moving, or anything destructive or irreversible. Name what needs doing in the summary. Do not report owner again for a situation an earlier outcome already escalated that has not changed. When genuinely in doubt, choose owner: a spurious escalation costs a glance, a swallowed one costs trust.'

function schedule({
  run,
  ms,
}: {
  run(): Promise<void>
  ms: number
}): () => void {
  const timer = setInterval(
    () => background({
      name: 'review',
      run,
    }),
    ms,
  ).unref()

  return () => clearInterval(timer)
}

function running({ state }: { state: TitanState }): boolean {
  const card = state.cards[TITAN_CARD]
  const activity = card?.sessionActivity ?? card?.activity

  return activity === 'working' || activity === 'interrupted'
    || Boolean(card?.attention.some(item => item.key === INTERRUPTED))
}

// The heartbeat: while work is in progress, a digest of it every reviewMinutes, doubling up to HEARTBEAT_MAX_MS while the digest stays the same.
export function startReviewTimer({
  titanId,
  wake,
  now = Date.now,
  interval = schedule,
  busy = () => false,
  state: shared = () => loadTitan({ titanId }).state,
  heartbeat = async () => 'main',
}: {
  titanId: string
  wake(): void
  now?(): number
  interval?({
    run,
    ms,
  }: {
    run(): Promise<void>
    ms: number
  }): () => void
  busy?(): boolean
  // The server passes the Titan it already holds; other callers read it from disk.
  state?(): TitanState
  // Offers the digest to the routine helper; without one, main gets every heartbeat.
  heartbeat?({
    tasks,
    prompt,
  }: {
    tasks: string[]
    prompt({ tasks }: { tasks: string[] }): string
  }): Promise<HeartbeatRoute>
}) {
  // ponytail: the pacing lives in memory, so a restart starts again from the base interval.
  let lastAt = now()
  let pause = 0
  let facts: string | undefined
  let previous = Promise.resolve()

  const review = async () => {
    try {
      const state = shared()
      const time = now()

      try {
        await fireReminders({
          titanId,
          at: new Date(time).toISOString(),
          state,
        })
      } catch (error) {
        log({
          level: 'error',
          operation: 'reminders',
          titanId,
          error,
        })
      }

      const base = readSettings().settings.reviewMinutes * MINUTE_MS
      const cards = inProgress({ state })

      if (!base || !cards.length) {
        facts = undefined
        lastAt = time

        return
      }

      if (!othrysRunsTitan({ state }) || running({ state }) || busy()) {
        return
      }

      const workerSeenAt = Object.fromEntries(Object.values(state.sessions ?? {}).map(session => [
        session.id,
        seenAt({ session }),
      ]))
      const digest = heartbeatDigest({
        state,
        cards,
        now: time,
        workerSeenAt,
      })
      const changed = digest.facts !== facts
      const next = changed ? base : Math.min(
        pause * 2,
        Math.max(
          HEARTBEAT_MAX_MS,
          base,
        ),
      )

      if (time < lastAt + next) {
        return
      }

      const route = await heartbeat({
        tasks: cards.map(card => card.id),
        prompt: ({ tasks }) => `${HEARTBEAT_RULES}\n${heartbeatDigest({
          state,
          cards: cards.filter(card => tasks.includes(card.id)),
          now: time,
          workerSeenAt,
        }).block}`,
      })

      if (route === 'busy') {
        return
      }

      if (route === 'main') {
        await withWriter({
          titanId,
          fn: ({ writer }) => {
            const decision = titanEvent({
              state: writer.state,
              meta: {
                at: new Date(time).toISOString(),
                actor: 'othrys',
              },
              cardId: TITAN_CARD,
              change: {
                type: 'titan.review',
                data: {
                  block: digest.block,
                  reminders: [],
                },
              },
            })

            if ('event' in decision) {
              writer.append({ event: decision.event })
            }
          },
        })
        wake()
      }

      facts = digest.facts
      pause = next
      lastAt = time
    } catch (error) {
      log({
        level: 'error',
        operation: 'review',
        titanId,
        error,
      })
    }
  }

  // ponytail: a call during a check runs after it rather than being dropped, so ticks may queue a few quick checks.
  const check = () => {
    previous = previous.then(review)

    return previous
  }

  const cancel = interval({
    run: check,
    ms: REVIEW_POLL_MS,
  })

  return {
    check,
    close: cancel,
  }
}
