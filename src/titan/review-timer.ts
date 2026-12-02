import { log } from '#app/diagnostics.ts'
import { TITAN_CARD } from './identity.ts'
import { titanEvent, othrysRunsTitan } from './titan.ts'
import { INTERRUPTED } from '#workers/session-attachments.ts'
import type { TitanState } from '#app/model.ts'
import type { Host } from '#app/host-types.ts'
import { loadTitan } from '#app/store.ts'
import { withWriter } from '#app/writer.ts'
import { heartbeatDigest, inProgress, MINUTE_MS } from './review.ts'
import { seenAt } from '#workers/presence.ts'
import { fireReminders } from '#tasks/fire-reminders.ts'
import { readSettings } from '#settings/store.ts'
import { background } from '#app/background.ts'

const REVIEW_POLL_MS = 15_000
const HEARTBEAT_MAX_MS = 120 * MINUTE_MS
const HEARTBEAT_RULES = 'Review the digest for each granted task. Read the task records when you need more detail. Use routine for ongoing work, unchanged waits, or chores your contract covers. Use owner for finished work, work ready for review or merge, owner decisions, blockers, failures, missing credentials, stuck workers, and destructive or irreversible actions. Name the action needed and skip unchanged situations you already escalated. When genuinely in doubt, choose owner.'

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

export function startReviewTimer({
  titanId,
  wake,
  now = Date.now,
  interval = schedule,
  busy = () => false,
  state: shared = () => loadTitan({ titanId }).state,
  heartbeat = ({
    tasks,
    main,
  }) => main({ tasks }),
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
  state?(): TitanState
  heartbeat?: Host['heartbeat']
}) {
  // ponytail: the pacing lives in memory, so a restart starts again from the base interval.
  let lastAt = now()
  let pause = 0
  let previousBase: number | undefined
  let facts: string | undefined
  let previous = Promise.resolve()
  let closed = false

  const review = async () => {
    if (closed) {
      return
    }

    try {
      try {
        await fireReminders({
          titanId,
          at: new Date(now()).toISOString(),
          state: shared(),
        })
      } catch (error) {
        log({
          level: 'error',
          operation: 'reminders',
          titanId,
          error,
        })
      }

      if (closed) {
        return
      }

      const state = shared()
      const time = now()
      const base = readSettings().settings.reviewMinutes * MINUTE_MS
      const cards = inProgress({ state })

      if (base !== previousBase) {
        if (previousBase !== undefined) {
          lastAt = time
        }

        previousBase = base
        facts = undefined
      }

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

      let reviewedThrough = state.seq

      // Records main's digest for these tasks, unless the Titan changed since the digest was built.
      const main = async ({ tasks }: { tasks: string[] }) => {
        const recorded = await withWriter({
          titanId,
          fn: ({ writer }) => {
            const current = writer.state
            const cadence = readSettings().settings.reviewMinutes * MINUTE_MS

            const available = othrysRunsTitan({ state: current }) && !running({ state: current })

            if (closed || cadence !== base || !available || busy()) {
              return false
            }

            if (current.seq !== reviewedThrough) {
              return false
            }

            const decision = titanEvent({
              state: current,
              meta: {
                at: new Date(time).toISOString(),
                actor: 'othrys',
              },
              cardId: TITAN_CARD,
              change: {
                type: 'titan.review',
                data: {
                  block: digest.block({ tasks }),
                  reminders: [],
                },
              },
            })

            if (!('event' in decision)) {
              return false
            }

            writer.append({ event: decision.event })
            reviewedThrough = decision.event.seq

            return true
          },
        })

        if (recorded) {
          wake()
        }

        return recorded
      }

      const delivered = await heartbeat({
        tasks: cards.map(card => card.id),
        prompt: ({ tasks }) => `${HEARTBEAT_RULES}\n${digest.block({ tasks })}`,
        main,
      })

      if (closed || !delivered) {
        return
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
    close() {
      closed = true
      cancel()
    },
  }
}
