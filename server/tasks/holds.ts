export interface Blocker {
  reason: string
  clear: string
}

export function holdBlocker({
  task,
  reason,
}: {
  task: string
  reason: string
}): Blocker {
  return {
    reason: `paused: ${reason}`,
    clear: `Resume task ${task} with othrys resume --task ${task}`,
  }
}
