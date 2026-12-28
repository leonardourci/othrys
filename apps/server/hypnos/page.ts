import { createHash } from 'node:crypto'
import { dayAfter, localDate, wallTime } from '#schedules/timing.ts'
import type { createNightRuntime } from './runtime.ts'
import type { Night } from './model.ts'
import type { nightWorkspace } from './workspace.ts'
import { nightRulesFile } from './paths.ts'

const clockTime = ({
  at,
  timeZone,
}: {
  at: string
  timeZone: string
}) => new Intl.DateTimeFormat(
  'en-GB',
  {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  },
).format(new Date(at))

export function nightPage({
  polis,
  workspace,
  night,
  facts,
  epoch,
  revision,
  unopenedNight,
}: {
  polis: string
  workspace: ReturnType<typeof nightWorkspace>
  night?: Night
  unopenedNight: string | null
  facts: ReturnType<ReturnType<typeof createNightRuntime>['view']>
  epoch: string
  revision: number
}) {
  const now = Date.now()
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const suggestedWakeTime = night ? clockTime({
    at: night.wakeAt,
    timeZone: night.timeZone,
  }) : ''
  let wakeAt = night && !night.endedAt ? night.wakeAt : ''

  if (!wakeAt && suggestedWakeTime) {
    let date = localDate({ at: now })
    let at = wallTime({
      date,
      time: suggestedWakeTime,
    })

    if (at <= now) {
      date = dayAfter({
        date,
        days: 1,
      })
      at = wallTime({
        date,
        time: suggestedWakeTime,
      })
    }

    wakeAt = new Date(at).toISOString()
  }

  return {
    available: true as const,
    workRevision: '',
    epoch,
    revision,
    polis,
    workspaceId: workspace.id,
    rulesFile: workspace.rulesFile,
    rulesMemoryFile: nightRulesFile({ polis }),
    rules: workspace.rules,
    rulesRevision: createHash('sha256').update(workspace.rules)
      .digest('hex'),
    night: night && !night.endedAt ? night : null,
    lastNight: night ?? null,
    unopenedNight,
    ...facts,
    suggestedWakeTime: suggestedWakeTime || null,
    timeZone,
    clockReading: performance.now(),
    now: new Date(now).toISOString(),
    clockNow: clockTime({
      at: new Date(now).toISOString(),
      timeZone,
    }),
    wakeDay: wakeAt ? wakeDay({
      at: wakeAt,
      now,
    }) : '',
    wakeTime: wakeAt ? clockTime({
      at: wakeAt,
      timeZone,
    }) : '',
  }
}

export type HypnosPage = ReturnType<typeof nightPage>
export type HypnosPageState = HypnosPage | {
  available: false
  polis: string
  error: string
}

function wakeDay({
  at,
  now,
}: {
  at: string
  now: number
}) {
  const today = localDate({ at: now })
  const date = localDate({ at: Date.parse(at) })

  if (date === today) {
    return 'today'
  }

  if (date === dayAfter({
    date: today,
    days: 1,
  })) {
    return 'tomorrow'
  }

  return date
}
