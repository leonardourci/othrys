import { scheduleRunPage, readSchedules, RECENT_RUNS, type SavedSchedule } from './read.ts'
import { scheduleVisible, scheduleView } from './schedules.service.ts'
import { dayAfter, scheduleTiming, wallTime } from './timing.ts'
import type { ScheduleRunSummary } from './model.ts'

const HOURS_IN_DAY = 24

export const MOST_DAYS = 42

const ABOVE_HOURLY_RUNS_OF_LONGEST_SPAN = MOST_DAYS * HOURS_IN_DAY + 1

export interface CalendarRun {
  at: string
  run?: Pick<ScheduleRunSummary, 'status' | 'late' | 'taskId' | 'detail' | 'notification'>
}

interface Span {
  start: number
  end: number
}

function recordedRuns({
  saved,
  start,
  end,
}: Span & { saved: SavedSchedule }): CalendarRun[] {
  const runs = saved.runs.length < RECENT_RUNS ? saved.runs : scheduleRunPage({
    saved,
    limit: Infinity,
  }).runs

  return runs.filter(run => Date.parse(run.dueAt) >= start && Date.parse(run.dueAt) < end)
    .map(({
      dueAt,
      status,
      late,
      taskId,
      detail,
      notification,
    }) => ({
      at: dueAt,
      run: {
        status,
        late,
        taskId,
        detail,
        notification,
      },
    }))
}

function expectedRuns({
  saved,
  start,
  end,
  now,
}: Span & {
  saved: SavedSchedule
  now: number
}): CalendarRun[] {
  const {
    schedule,
    runs,
  } = saved
  const expected: CalendarRun[] = []

  if (!schedule?.enabled || saved.deleted) {
    return expected
  }

  let from = Math.max(
    now,
    start - 1,
  )

  while (expected.length < ABOVE_HOURLY_RUNS_OF_LONGEST_SPAN) {
    const { next } = scheduleTiming({
      schedule,
      runs,
      now: from,
    })
    const at = next ? Date.parse(next.at) : end

    if (!next || at >= end) {
      break
    }

    expected.push({ at: next.at })
    from = at
  }

  return expected
}

// What ran and what is expected from one local day up to another, the last one left out.
export function scheduleCalendar({
  titanId,
  from,
  days,
  now,
}: {
  titanId: string
  from: string
  days: number
  now: number
}) {
  const midnight = ({ date }: { date: string }) => wallTime({
    date,
    time: '00:00',
  })
  const span = {
    start: midnight({ date: from }),
    end: midnight({
      date: dayAfter({
        date: from,
        days,
      }),
    }),
  }

  return readSchedules({ deleted: true })
    .filter(saved => !saved.issue && scheduleVisible({
      saved,
      titanId,
    }))
    .map(saved => ({
      saved,
      entry: scheduleView({
        saved,
        now,
      }),
    }))
    .map(({
      saved,
      entry,
    }) => ({
      entry,
      deleted: saved.deleted,
      runs: [
        ...recordedRuns({
          saved,
          ...span,
        }),
        ...entry.issue ? [] : expectedRuns({
          saved,
          now,
          ...span,
        }),
      ].sort((
        left,
        right,
      ) => left.at.localeCompare(right.at)),
    }))
    .filter(({ runs }) => runs.length)
}

export type ScheduleCalendar = ReturnType<typeof scheduleCalendar>
