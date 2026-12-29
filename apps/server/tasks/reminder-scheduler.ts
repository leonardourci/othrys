const LONGEST_TIMER_MS = 2 ** 31 - 1
const RETRY_MS = 100

export interface ReminderScheduler {
  now(): number
  schedule({
    at,
    fire,
  }: {
    at: number
    fire(): void
  }): () => void
}

export const systemReminderScheduler: ReminderScheduler = {
  now: () => Date.now(),
  schedule: ({
    at,
    fire,
  }) => {
    let timer: ReturnType<typeof setTimeout>

    const wait = () => {
      const remaining = at - Date.now()

      if (remaining > LONGEST_TIMER_MS) {
        timer = setTimeout(
          wait,
          LONGEST_TIMER_MS,
        )

        return
      }

      timer = setTimeout(
        fire,
        remaining > 0 ? remaining : RETRY_MS,
      )
    }

    wait()

    return () => clearTimeout(timer)
  },
}
