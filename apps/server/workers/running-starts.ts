import { TitanError } from '#store/errors.ts'

interface Start {
  task: string
  controller: AbortController
  attached: boolean
  ended: PromiseWithResolvers<void>
}

const starts = new Set<Start>()

const startsOf = ({ task }: { task: string }) => [...starts].filter(start => start.task === task)

export function beginStart({ task }: { task: string }) {
  const start: Start = {
    task,
    controller: new AbortController(),
    attached: false,
    ended: Promise.withResolvers(),
  }
  starts.add(start)

  return {
    signal: start.controller.signal,
    end() {
      starts.delete(start)
      start.ended.resolve()
    },
  }
}

export const isStarting = ({ task }: { task: string }) => startsOf({ task }).length > 0

export const startSignal = ({ task }: { task: string }) =>
  AbortSignal.any(startsOf({ task }).map(({ controller }) => controller.signal))

// KEEP: The signal also ends the open session, so once the task has its agent a stop must not use it any more.
export function startAttached({ task }: { task: string }): void {
  for (const start of startsOf({ task })) {
    start.attached = true
  }
}

// KEEP: Answers once nothing of the start is left, so the next one finds the task free.
export async function stopStart({ task }: { task: string }): Promise<void> {
  const running = startsOf({ task })

  for (const { controller } of running.filter(({ attached }) => !attached)) {
    controller.abort(new TitanError({
      message: 'stopped before the agent got anything',
      code: 'START_STOPPED',
      help: ['Start it again, or send the message again, when you want it to go on'],
    }))
  }

  await Promise.all(running.map(({ ended }) => ended.promise))
}
