import { log } from '#app/diagnostics.ts'
import type { TitanState } from '#app/model.ts'
import { fireReminders } from '#tasks/fire-reminders.ts'
import { background } from '#app/background.ts'

const REMINDER_POLL_MS = 15_000

// Fires due task reminders on a short poll and whenever the server tick asks.
export function startReminderTimer({
  titanId,
  state,
}: {
  titanId: string
  state(): TitanState
}) {
  let previous = Promise.resolve()
  let closed = false

  const fire = async () => {
    if (closed) {
      return
    }

    try {
      await fireReminders({
        titanId,
        at: new Date().toISOString(),
        state: state(),
      })
    } catch (error) {
      log({
        level: 'error',
        operation: 'reminders',
        titanId,
        error,
      })
    }
  }

  // ponytail: a call during a check runs after it rather than being dropped, so ticks may queue a few quick checks.
  const check = () => {
    previous = previous.then(fire)

    return previous
  }

  const timer = setInterval(
    () => background({
      name: 'reminders',
      run: check,
    }),
    REMINDER_POLL_MS,
  ).unref()

  return {
    check,
    close() {
      closed = true
      clearInterval(timer)
    },
  }
}
