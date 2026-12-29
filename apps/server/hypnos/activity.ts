import { nativeHome } from '#store/native-home.ts'
import { RUNNING } from '#tasks/state-changes.ts'
import { stretchesSaved } from '#tasks/times.ts'
import { readTimes } from '#tasks/times-file.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { HypnosFact } from './page.ts'
import type { PeriodLocation } from './paths.ts'

export function activityFacts({
  titanId,
  period,
  titles,
  ownerAt,
}: PeriodLocation & {
  titles: ReadonlyMap<string, string>
  ownerAt({
    task,
    at,
  }: {
    task: string
    at: string
  }): string | undefined
}): HypnosFact[] {
  const from = Date.parse(period.startedAt)
  const to = period.endedAt ? Date.parse(period.endedAt) : Infinity
  const facts: HypnosFact[] = []
  const changes = new Map<string, Map<string, string | undefined>>()

  for (const stretch of stretchesSaved({
    period: {
      from,
      to,
    },
  })) {
    const { task } = stretch

    if (task === TITAN_CARD) {
      continue
    }

    const opened = new Date(stretch.from).toISOString()
    const recordedTitan = ownerAt({
      task,
      at: opened,
    }) ?? stretch.titan

    if (recordedTitan !== titanId) {
      continue
    }

    let timeline = changes.get(task)

    if (!timeline) {
      const place = nativeHome().files.locateTask({ task })
      const times = place && readTimes({
        ...place,
        task,
        from: period.startedAt,
      })
      timeline = new Map()

      for (const line of times?.changes ?? []) {
        if (line.state === RUNNING) {
          timeline.set(
            `start:${line.at}`,
            line.why,
          )
        } else {
          timeline.set(
            `stop:${line.at}`,
            line.why,
          )
        }
      }

      changes.set(
        task,
        timeline,
      )
    }

    const at = stretch.from < from ? period.startedAt : opened
    const stopped = !stretch.open && stretch.to <= to
    const through = stopped ? new Date(stretch.to).toISOString() : period.endedAt
    const startReason = stretch.from < from ? 'Already running when Away started' : timeline.get(`start:${opened}`)
    const stopReason = stopped && timeline.get(`stop:${through}`)
    let state = 'Running'

    if (stopped) {
      state = 'Ran'
    } else if (period.endedAt) {
      state = 'Running when Away ended'
    }

    facts.push({
      kind: 'activity',
      titanId,
      taskId: task,
      at,
      to: through,
      title: titles.get(task) ?? task,
      text: [
        state,
        startReason,
        stopReason,
      ].filter(Boolean).join(' · '),
    })
  }

  return facts
}
