import { processStart } from '#store/process-identity.ts'
import type { DeslopRun } from './run-file.ts'

function processExists({ pid }: { pid: number }): boolean {
  try {
    process.kill(
      pid,
      0,
    )

    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// A run file says running for ever when its process was killed, and the system gives the process number to another
// program later. That one started after the run did; deslop's own process started before it.
export async function runProcessGone({
  run,
  confirmed,
}: {
  run: DeslopRun
  confirmed: Set<string>
}): Promise<boolean> {
  if (!processExists({ pid: run.pid })) {
    return true
  }

  if (confirmed.has(run.id)) {
    return false
  }

  const start = await processStart({ pid: run.pid })
  const startedLater = start !== null && Date.parse(`${start} UTC`) > Date.parse(run.startedAt)

  if (start === null || startedLater) {
    return true
  }

  confirmed.add(run.id)

  return false
}
