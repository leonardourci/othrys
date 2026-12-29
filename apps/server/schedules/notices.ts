import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { withWriter } from '#store/writer.ts'
import { titanExists } from '#store/store.ts'
import { applyDecision } from '#store/decision.ts'
import type { TitanState } from '#store/model.ts'
import { queueUpdates } from '#titan/queue-updates.ts'
import { titanActor } from '#cli/request-context.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { UPDATE_VERSION_MARK } from '#titan/wake-items.ts'
import type { WakeKind } from '#titan/wake-reasons.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { readSchedules } from './read.ts'
import { recordSchedule } from './files.ts'
import { runRequest } from './run-folders.ts'
import { actionWords, whenWords } from './words.ts'
import { PREVIOUS_RUN_NEEDS_OWNER } from './names.ts'
import type { Schedule, ScheduleRun } from './model.ts'

const scheduleLink = ({ schedule }: { schedule: Schedule }) =>
  `[${schedule.title}](/titan/${encodeURIComponent(schedule.titanId)}/?schedule=${schedule.id})`

async function tellTitan({
  titanId,
  id,
  at,
  kind,
  episode = id,
  mainOnly,
  detail,
}: {
  titanId: string
  id: string
  at: string
  kind: WakeKind
  episode?: string
  mainOnly?: boolean
  detail({ state }: { state: TitanState }): string
}): Promise<void> {
  await withWriter({
    titanId,
    fn: ({ writer }) => applyDecision({
      writer,
      decision: queueUpdates({
        state: writer.state,
        meta: {
          id,
          at,
        },
        items: [
          {
            card: TITAN_CARD,
            episode,
            ...mainOnly ? { mainOnly } : {},
            reason: {
              kind,
              detail: detail({ state: writer.state }),
            },
          },
        ],
      }),
    }),
  })
}

export async function sendScheduledMessage({
  schedule,
  text,
  run,
}: {
  schedule: Schedule
  text: string
  run: ScheduleRun
}): Promise<void> {
  const late = run.late ? `, late, due ${run.dueAt}` : ''
  await tellTitan({
    titanId: schedule.titanId,
    id: `schedule:${run.id}:message`,
    at: run.recordedAt,
    kind: 'reminder due',
    mainOnly: true,
    detail: () => `${text}\n(schedule ${scheduleLink({ schedule })}${late})`,
  })
}

function changeWord({
  before,
  after,
}: {
  before?: Schedule
  after?: Schedule
}): string | undefined {
  if (!after) {
    return before && 'deleted'
  }

  if (!before) {
    return 'new'
  }

  const {
    title,
    when,
    action,
  } = before
  const same = isDeepStrictEqual(
    {
      title,
      when,
      action,
    },
    {
      title: after.title,
      when: after.when,
      action: after.action,
    },
  )

  if (!same) {
    return 'changed'
  }

  if (before.enabled !== after.enabled) {
    return after.enabled ? 'turned on' : 'turned off'
  }

  return undefined
}

// A Titan hears of schedules somebody else made, so it can fold related work together.
export async function tellScheduleChange({
  before,
  after,
  actor,
  now,
}: {
  before?: Schedule
  after?: Schedule
  actor: string
  now: number
}): Promise<void> {
  const schedule = after ?? before

  if (!schedule || titanActor({ actor })) {
    return
  }

  const moved = before && after && before.titanId !== after.titanId
  const told = moved ? [
    {
      schedule: before,
      word: 'moved to another Titan',
    },
    {
      schedule: after,
      word: 'new',
    },
  ] : [
    {
      schedule,
      word: changeWord({
        before,
        after,
      }),
    },
  ]

  for (const {
    schedule,
    word,
  } of told) {
    if (!word || !titanExists({ titanId: schedule.titanId })) {
      continue
    }

    const id = `schedule:${schedule.id}:change${UPDATE_VERSION_MARK}${randomUUID()}`
    const topic = `schedule:${schedule.id}:change${UPDATE_VERSION_MARK}`
    await tellTitan({
      titanId: schedule.titanId,
      id,
      at: new Date(now).toISOString(),
      kind: 'schedule',
      detail: ({ state }) => {
        const unheard = state.contextNotes?.find(note => note.episode?.startsWith(topic))
        const stillNew = word === 'changed' && unheard?.text.includes(' · new · ')
        const link = scheduleLink({ schedule })

        return word === 'deleted' ? `${link} · deleted` : [
          link,
          stillNew ? 'new' : word,
          whenWords(schedule),
          actionWords(schedule),
        ].join(' · ')
      },
    })
  }
}

const reported = new Set<string>()

export async function queueScheduleNotices({
  titanId,
  closed,
}: {
  titanId: string
  closed(): boolean
}): Promise<void> {
  for (const saved of readSchedules()) {
    const schedule = saved.schedule

    if (saved.issue || !schedule || schedule.titanId !== titanId) {
      continue
    }

    for (const run of saved.runs) {
      const needsOwner = run.status === 'skipped' && run.detail === PREVIOUS_RUN_NEEDS_OWNER

      if (closed() || run.noticeQueued || run.status !== 'failed' && !needsOwner) {
        continue
      }

      let target = titanId
      const started = performance.now()

      try {
        const request = runRequest({
          folder: saved.folder,
          run,
        })
        target = request?.titanId ?? titanId
        const link = scheduleLink({
          schedule: {
            ...schedule,
            title: request?.title ?? schedule.title,
          },
        })
        const failure = run.status === 'failed' ? 'Failed to start. ' : ''
        await tellTitan({
          titanId: target,
          id: `schedule:${run.id}:notice`,
          at: run.recordedAt,
          kind: 'schedule',
          detail: () => `${link} · run ${run.id}: ${failure}${run.detail ?? 'The scheduled run failed'}`,
        })
        recordSchedule({
          saved,
          actor: 'othrys',
          now: Date.now(),
          change: {
            t: 'schedule.run',
            run: {
              ...run,
              noticeQueued: true,
            },
          },
        })
        reported.delete(run.id)
      } catch (error) {
        if (!reported.has(run.id)) {
          reported.add(run.id)
          log({
            level: 'error',
            operation: 'schedules.notice',
            titanId: target,
            correlationId: run.id,
            ms: performance.now() - started,
            error,
          })
        }
      }
    }
  }
}
