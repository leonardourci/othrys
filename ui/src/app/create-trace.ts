const log: unknown[] = []

export function createTrace({ entry }: { entry: Record<string, unknown> }) {
  log.push(entry)
  Object.assign(
    window,
    { createLog: log },
  )
}
