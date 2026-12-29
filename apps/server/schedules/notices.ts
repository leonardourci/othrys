import { withWriter } from '#store/writer.ts'
import { applyDecision } from '#store/decision.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { readSchedules } from './read.ts'
import { recordSchedule } from './files.ts'
import { runRequest } from './run-folders.ts'
import { PREVIOUS_RUN_NEEDS_OWNER } from './names.ts'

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
        const id = `schedule:${run.id}:notice`
        const title = request?.title ?? schedule.title
        const link = `[${title}](/titan/${encodeURIComponent(titanId)}/?schedule=${schedule.id})`
        const detail = `${link} · run ${run.id}: ${run.status === 'failed' ? 'Failed to start. ' : ''}${run.detail ?? 'The scheduled run failed'}`
        await withWriter({
          titanId: target,
          fn: ({ writer }) => applyDecision({
            writer,
            decision: titanEvent({
              state: writer.state,
              cardId: TITAN_CARD,
              meta: {
                id,
                at: run.recordedAt,
                actor: 'othrys',
              },
              change: {
                type: 'titan.wakes-observed',
                data: {
                  checked: [],
                  items: [
                    {
                      card: TITAN_CARD,
                      episode: id,
                      reason: {
                        kind: 'schedule',
                        detail,
                      },
                    },
                  ],
                },
              },
            }),
          }),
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
