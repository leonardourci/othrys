import { until, type Titan } from './othrys.ts'

export const MINUTE_MS = 60_000

export const minutesFrom = ({
  time,
  minutes,
}: {
  time: string
  minutes: number
}) => new Date(Date.parse(time) + minutes * MINUTE_MS).toISOString()

interface SavedSpan {
  state: string
  from: string
}

// A task whose first turn is over, and when that turn was saved as started.
export async function workedTask({
  titan,
  key,
}: {
  titan: Titan
  key: string
}): Promise<{
  id: string
  worked: string
}> {
  await titan.startTask({ key })
  const worked = await until({
    what: 'the first turn to be saved as ended',
    check: async () => {
      const { spans } = await titan.owner({
        args: [
          'task',
          'times',
          key,
        ],
      })
      const saved = spans as SavedSpan[]

      return saved.at(-1)?.state === 'idle' && saved.find(span => span.state === 'running')?.from
    },
  })
  const { id } = await titan.task({ key })

  return {
    id: id as string,
    worked,
  }
}
