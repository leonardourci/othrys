const WAKE_GAP_MS = 2000

let lastWake = -Infinity

// Many agents that a limit or a pause held back may go on at the same moment. Each start is work for the
// computer and for every page, so Othrys starts them one after another, across all Titans.
export function createWakeLine({ retry }: { retry(): void }) {
  let timer: ReturnType<typeof setTimeout> | undefined

  return {
    // Whether an agent may start now; when it may not, retry runs as soon as the next one may.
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
