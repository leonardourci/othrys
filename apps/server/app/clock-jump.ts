const JUMP_MS = 1000

// Timers count elapsed time, sleep included, so only a clock that was set makes them miss their moment.
export function createClockJumpCheck({ jumped }: { jumped(): void }) {
  const readOffset = () => Date.now() - performance.now()
  let offset = readOffset()

  return () => {
    const current = readOffset()

    if (Math.abs(current - offset) < JUMP_MS) {
      return
    }

    offset = current
    jumped()
  }
}
