import type { ReminderScheduler } from '#tasks/reminder-scheduler.ts'

export const NOTICE_QUIET_MS = 60_000

export function createNoticeClock({
  clock,
  changed,
}: {
  clock: ReminderScheduler
  changed(): void
}) {
  let freeSince: number | undefined
  let deadline: number | undefined
  let cancel = () => {}

  const reset = () => {
    cancel()
    deadline = undefined
    freeSince = undefined
  }

  return {
    reset,
    ready: ({
      active,
      free,
    }: {
      active: boolean
      free: boolean
    }) => {
      if (!active) {
        reset()

        return false
      }

      const now = clock.now()

      if (!free) {
        freeSince = undefined
      } else if (freeSince === undefined) {
        freeSince = now
      }

      const at = (freeSince ?? now) + NOTICE_QUIET_MS

      if (at <= now) {
        cancel()
        deadline = undefined

        return true
      }

      if (deadline !== at) {
        cancel()
        deadline = at
        cancel = clock.schedule({
          at,
          fire: () => {
            deadline = undefined
            changed()
          },
        })
      }

      return false
    },
  }
}
