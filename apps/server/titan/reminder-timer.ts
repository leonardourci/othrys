import { log } from '#diagnostics/diagnostics.ts'
import type { TitanState } from '#store/model.ts'
import { fireReminders } from '#tasks/fire-reminders.ts'
import { background } from '#app/background.ts'
import { endDueLoan } from './agent-loan.ts'

const REMINDER_POLL_MS = 15_000

export function startReminderTimer({
  titanId,
  state,
}: {
  titanId: string
  state(): TitanState
}) {
  let pendingReminderCheck = Promise.resolve()
  let closed = false

  const fire = async () => {
    if (closed) {
      return
    }

    try {
      const due = {
        titanId,
        at: new Date().toISOString(),
      }
      await fireReminders({
        ...due,
        state: state(),
      })
      await endDueLoan({
        ...due,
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

  const timer = setInterval(
    () => background({
      name: 'reminders',
      run: () => {
        pendingReminderCheck = pendingReminderCheck.then(fire)

        return pendingReminderCheck
      },
    }),
    REMINDER_POLL_MS,
  ).unref()

  return {
    close() {
      closed = true
      clearInterval(timer)
    },
  }
}
