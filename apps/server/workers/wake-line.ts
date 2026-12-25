const WAKE_GAP_MS = 2000

let lastWake = -Infinity

export function createWakeLine({ retry }: { retry(): void }) {
  let timer: ReturnType<typeof setTimeout> | undefined

  return {
    mayWake: (): boolean => {
      const wait = lastWake + WAKE_GAP_MS - performance.now()

      if (wait <= 0) {
        lastWake = performance.now()

        return true
      }

      timer ??= setTimeout(
        () => {
          timer = undefined
          retry()
        },
        wait,
      )
      timer.unref()

      return false
    },
  }
}
