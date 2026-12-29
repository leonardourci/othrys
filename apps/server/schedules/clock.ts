import { queueScheduleNotices } from './notices.ts'
import { PREVIOUS_RUN_NEEDS_OWNER } from './names.ts'
import { TitanError } from '#store/errors.ts'
import { indexedTaskOwner } from '#store/task-index.ts'
import { othrysHome } from '#store/paths.ts'
import { randomUUID } from 'node:crypto'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { applyDecision } from '#store/decision.ts'
import { planTaskChange } from '#tasks/plans.ts'
import { noteOnce } from '#tasks/notes.ts'
import { taskDone } from '#tasks/select.ts'
import { waitingOnOwner } from '#tasks/worker-wait.ts'
import { mayRun } from '#pauses/gate.ts'
import { findProject } from '#projects/read.ts'
import { startTask } from '#workers/start.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { readSchedules, type SavedSchedule } from './read.ts'
import { recordSchedule } from './files.ts'
import { runRequest } from './run-folders.ts'
import { notifyScheduledReminder, scheduleUnavailable } from './schedules.service.ts'
import { scheduleTiming } from './timing.ts'
import type { Schedule, ScheduleRun } from './model.ts'

const LATE_MS = 60_000

function expired({
  schedule,
  run,
}: {
  schedule: Schedule
  run?: ScheduleRun
}): boolean {
  return !!run && !!schedule.activeFrom && Date.parse(run.dueAt) < Date.parse(schedule.activeFrom)
}

function mayStart({
  schedule,
  run,
}: {
  schedule: Schedule
  run?: ScheduleRun
}): boolean {
  if (schedule.action.kind === 'reminder') {
    return true
  }

  const state = loadTitan({ titanId: schedule.titanId }).state

  return mayRun({
    state,
    account: null,
    card: run?.taskId && state.cards[run.taskId] || {
      id: `schedule:${schedule.id}`,
      project: schedule.action.project ? findProject({
        state,
        ref: schedule.action.project,
        attached: true,
      }).name : undefined,
    },
  })
}

export async function startScheduledWorker({
  schedule,
  run,
}: {
  schedule: Schedule
  run: ScheduleRun
}): Promise<void> {
  const action = schedule.action

  if (action.kind !== 'worker' || !run.taskId) {
    throw new TitanError({
      code: 'SCHEDULE_RUN',
      message: 'This worker run has no saved task ID',
    })
  }

  const task = run.taskId
  const meta = {
    id: `schedule:${run.id}:create`,
    at: run.recordedAt,
    actor: 'othrys',
    reason: `Schedule ${schedule.id}, run ${run.id}`,
  }
  await withWriter({
    titanId: schedule.titanId,
    fn: ({ writer }) => {
      if (writer.state.eventIds[meta.id] !== undefined) {
        return
      }

      applyDecision({
        writer,
        decision: planTaskChange({
          state: writer.state,
          titanId: schedule.titanId,
          cardId: task,
          meta,
          operation: {
            op: 'task.create',
            key: `schedule:${run.id}`,
            title: schedule.title,
            brief: action.instructions,
            project: action.project,
            noStart: true,
          },
        }),
      })
    },
  })
  await noteOnce({
    titanId: schedule.titanId,
    task,
    source: `schedule:${schedule.id}:${run.id}`,
    meta,
    text: `[Schedule: ${schedule.title}](/titan/${encodeURIComponent(schedule.titanId)}/?schedule=${schedule.id}) · run ${run.id} · due ${run.dueAt}`,
  })
  const {
    harness,
    ...override
  } = action.agent ?? {}
  await startTask({
    titanId: schedule.titanId,
    task,
    level: action.level,
    harness,
    override,
    meta: {
      ...meta,
      id: `schedule:${run.id}:start`,
    },
  })
}

export function createScheduleClock({
  titanId,
  now,
  changed,
  closed,
  startWorker = startScheduledWorker,
}: {
  titanId: string
  now(): number
  changed(): void
  closed(): boolean
  startWorker?: typeof startScheduledWorker
}) {
  const running = new Map<string, Promise<void>>()
  const attempted = new Set<string>()
  const deferred = new Map<string, number>()

  const eligible = ({ saved }: { saved: SavedSchedule }) => {
    const schedule = saved.schedule
    const pending = saved.runs.find(run => run.status === 'pending')

    if (schedule?.titanId !== titanId || !schedule.enabled || saved.issue
      || scheduleUnavailable({ schedule })) {
      return false
    }

    if (expired({
      schedule,
      run: pending,
    })) {
      return true
    }

    const request = pending && runRequest({
      folder: saved.folder,
      run: pending,
    })

    return mayStart({
      schedule: request ?? schedule,
      run: pending,
    })
  }

  const execute = async ({ saved }: { saved: SavedSchedule }) => {
    const started = performance.now()
    const schedule = saved.schedule!
    const pending = saved.runs.find(run => run.status === 'pending')
    const occurrence = scheduleTiming({
      schedule,
      runs: saved.runs,
      now: now(),
    }).due

    if (!pending && !occurrence || pending && attempted.has(pending.id)) {
      return
    }

    let run = pending

    if (run && expired({
      schedule,
      run,
    })) {
      const skipped: ScheduleRun = {
        ...run,
        status: 'skipped',
        detail: 'Schedule changed before the run started',
      }
      delete skipped.taskId
      recordSchedule({
        saved,
        actor: 'othrys',
        now: now(),
        change: {
          t: 'schedule.run',
          run: skipped,
        },
      })
      attempted.delete(run.id)
      deferred.delete(run.id)

      return
    }

    if (!run) {
      run = {
        id: randomUUID(),
        scheduleId: schedule.id,
        dueAt: occurrence!.at,
        recordedAt: new Date(now()).toISOString(),
        late: occurrence!.missed === true || now() - Date.parse(occurrence!.at) >= LATE_MS,
        status: 'pending',
        request: structuredClone(schedule),
      }

      if (schedule.generation) {
        run.generation = schedule.generation
      }

      if (occurrence?.localDate) {
        run.localDate = occurrence.localDate
      }

      const previousId = saved.activeRun?.taskId
      const owner = previousId && indexedTaskOwner({
        home: othrysHome(),
        task: previousId,
      })
      const previousState = owner ? loadTitan({ titanId: owner }).state : undefined
      const previous = previousId ? previousState?.cards[previousId] : undefined

      if (schedule.action.kind === 'worker' && previous && !previous.hidden && !taskDone({ card: previous })) {
        run.status = 'skipped'
        run.detail = waitingOnOwner({ card: previous }) ? PREVIOUS_RUN_NEEDS_OWNER : 'Previous run is still working'
      }

      if (schedule.action.kind === 'worker' && run.status === 'pending') {
        run.taskId = `task-${randomUUID()}`
      }

      saved = recordSchedule({
        saved,
        change: {
          t: 'schedule.run',
          run,
        },
        actor: 'othrys',
        now: now(),
      })

      if (run.status === 'skipped') {
        return
      }
    }

    const request = runRequest({
      folder: saved.folder,
      run,
    }) ?? schedule
    run = {
      ...run,
      request,
    }

    try {
      if (closed() || !mayStart({
        schedule: request,
        run,
      })) {
        return
      }

      deferred.delete(run.id)
      attempted.add(run.id)

      if (request.action.kind === 'reminder') {
        const receipt = await notifyScheduledReminder({
          titanId: request.titanId,
          id: run.id,
          title: request.title,
          body: request.action.text,
          scheduleId: request.id,
          dueAt: run.dueAt,
        })
        run = {
          ...run,
          status: 'due',
          notification: receipt.status,
        }
      } else {
        await startWorker({
          schedule: request,
          run,
        })
        run = {
          ...run,
          status: 'started',
        }
      }
    } catch (error) {
      if (error instanceof TitanError && error.code === 'PAUSED') {
        attempted.delete(run.id)

        if (mayStart({
          schedule: request,
          run,
        })) {
          deferred.set(
            run.id,
            now() + LATE_MS,
          )
        }

        return
      }

      if (closed()) {
        return
      }

      run = {
        ...run,
        status: 'failed',
        detail: error instanceof Error ? error.message : 'The run failed',
      }
      log({
        level: 'error',
        operation: 'schedules.run',
        titanId,
        correlationId: run.id,
        ms: performance.now() - started,
        error,
      })
    }

    if (!closed()) {
      recordSchedule({
        saved,
        change: {
          t: 'schedule.run',
          run,
        },
        actor: 'othrys',
        now: now(),
      })
      attempted.delete(run.id)
    }
  }

  const timingOrLog = ({ saved }: { saved: SavedSchedule }) => {
    try {
      return scheduleTiming({
        schedule: saved.schedule!,
        runs: saved.runs,
        now: now(),
      })
    } catch (error) {
      log({
        level: 'error',
        operation: 'schedules.candidates',
        titanId,
        correlationId: saved.id,
        error,
      })

      return undefined
    }
  }

  const candidates = (): SavedSchedule[] => {
    try {
      return readSchedules().filter(saved => {
        try {
          return eligible({ saved }) && !running.has(saved.id)
        } catch (error) {
          log({
            level: 'error',
            operation: 'schedules.candidates',
            titanId,
            correlationId: saved.id,
            error,
          })

          return false
        }
      })
    } catch (error) {
      log({
        level: 'error',
        operation: 'schedules.candidates',
        titanId,
        error,
      })

      return []
    }
  }

  return {
    check: async () => {
      await queueScheduleNotices({
        titanId,
        closed,
      })

      for (const saved of candidates()) {
        if (closed()) {
          return
        }

        const pending = saved.runs.find(run => run.status === 'pending')
        const timing = timingOrLog({ saved })

        if (!timing) {
          continue
        }

        const due = timing.due
        const held = pending && (attempted.has(pending.id)
          || (deferred.get(pending.id) ?? 0) > now())

        if (!pending && !due || held) {
          continue
        }

        const work = execute({ saved }).catch(error => log({
          level: 'error',
          operation: 'schedules.run',
          titanId,
          correlationId: saved.id,
          error,
        }))
          .finally(() => {
            running.delete(saved.id)
            changed()
          })
        running.set(
          saved.id,
          work,
        )
      }
    },
    deadline: () => {
      const deadlines = candidates().flatMap(saved => {
        const pending = saved.runs.find(run => run.status === 'pending')

        if (pending && attempted.has(pending.id)) {
          return []
        }

        if (pending) {
          return [
            Math.max(
              now(),
              deferred.get(pending.id) ?? 0,
            ),
          ]
        }

        const timing = timingOrLog({ saved })
        const at = timing?.due?.at ?? timing?.next?.at

        return at ? [Date.parse(at)] : []
      })

      return deadlines.length ? Math.min(...deadlines) : undefined
    },
    running: () => running.size ? Promise.all(running.values()) : undefined,
  }
}
