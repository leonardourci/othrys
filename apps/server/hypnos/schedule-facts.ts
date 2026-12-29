import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { readSchedules, type SavedSchedule } from '#schedules/read.ts'
import { scheduleChange, type Schedule, type ScheduleRun } from '#schedules/model.ts'
import { TitanError } from '#store/errors.ts'
import { readLog } from '#store/log.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { HypnosFact } from './page.ts'
import type { PeriodLocation } from './paths.ts'

const cache = new WeakMap<SavedSchedule, HypnosFact[]>()

function changesOf({ saved }: { saved: SavedSchedule }) {
  const known = cache.get(saved)

  if (known) {
    return known
  }

  let definition: Schedule | undefined
  const runs = new Map<string, ScheduleRun>()
  const changes: HypnosFact[] = []
  readLog({
    path: join(
      saved.folder,
      'schedule.log',
    ),
    readOnly: true,
    rejectNewerVersions: true,
    accept: ({ entry }) => {
      const change = scheduleChange.parse(entry)

      if (change.t === 'schedule.saved') {
        definition = change.schedule
      }

      if (!definition) {
        return
      }

      const {
        titanId,
        title,
        action,
      } = definition
      const fact: HypnosFact = {
        kind: 'schedule',
        titanId,
        title,
        at: entry.at,
        taskId: TITAN_CARD,
        text: 'Schedule deleted',
      }

      if (change.t === 'schedule.saved') {
        const description = action.kind === 'reminder' ? action.text : action.instructions
        fact.text = `${definition.enabled ? 'Scheduled' : 'Disabled'} · ${description}`
      } else if (change.t === 'schedule.run') {
        const {
          noticeQueued,
          ...run
        } = change.run

        if (noticeQueued && isDeepStrictEqual(
          runs.get(run.id),
          run,
        )) {
          return
        }

        runs.set(
          run.id,
          run,
        )
        fact.taskId = run.taskId ?? TITAN_CARD
        fact.text = [
          run.status,
          run.dueAt,
          run.detail,
        ].filter(Boolean).join(' · ')
      }

      changes.push(fact)
    },
  })
  cache.set(
    saved,
    changes,
  )

  return changes
}

// Schedules load from a snapshot, so damage in older log lines first shows here.
function readableChanges({ saved }: { saved: SavedSchedule }) {
  try {
    return changesOf({ saved })
  } catch (error) {
    if (error instanceof TitanError || error instanceof z.ZodError) {
      return undefined
    }

    throw error
  }
}

export function scheduleFacts({
  titanId,
  period,
  warnings,
}: PeriodLocation & { warnings: string[] }) {
  const facts: HypnosFact[] = []

  for (const saved of readSchedules({ deleted: true })) {
    const changes = saved.issue ? undefined : readableChanges({ saved })

    if (!changes) {
      warnings.push(`Schedule history ${saved.id} could not be read.`)
      continue
    }

    for (const change of changes) {
      if (change.titanId === titanId && change.at >= period.startedAt
        && (!period.endedAt || change.at <= period.endedAt)) {
        facts.push(change)
      }
    }
  }

  return facts
}
