import { useEffect, useRef, useState } from 'react'
import type { ScheduleRun } from '#schedules/model.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import type { Command } from '#web-connection/connection.ts'
import { TaskReference } from '#web-tasks/task-reference.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { scheduleMoment } from './format.ts'

function runLabel({ run }: { run: ScheduleRun }) {
  if (run.status === 'failed' || run.status === 'skipped') {
    return run.detail ?? run.status
  }

  if (run.status === 'pending') {
    return 'Waiting to start'
  }

  if (run.status === 'due') {
    return run.notification === 'held' ? 'Notification held' : 'Notification queued'
  }

  return run.late ? 'Started late' : 'Started'
}

export function RunRow({
  run,
  title,
  timezone,
  openTask,
}: {
  run: ScheduleRun
  title?: string
  timezone: string
  openTask({ id }: { id: string }): void
}) {
  const tone = run.status === 'failed' ? 'text-red' : run.status === 'skipped' ? 'text-gold' : 'text-muted'

  return (
    <div className="flex items-start gap-3 border-b border-line py-2.5 last:border-0" data-run-id={run.id}>
      <time className="shrink-0 text-meta text-muted" dateTime={run.dueAt}>{scheduleMoment({
        at: run.dueAt,
        timezone,
      })}
      </time>
      <div className="min-w-0 flex-1 wrap-anywhere"><div className={tone}>{runLabel({ run })}</div>
        {title && <div className="text-meta text-muted">{title}</div>}
        {run.late && (
          <div className="text-meta text-muted">Late · recorded {scheduleMoment({
            at: run.recordedAt,
            timezone,
          })}
          </div>
        )}
        {run.detail && run.detail !== runLabel({ run }) && <p className="text-meta text-muted">{run.detail}</p>}
        {run.taskId && (
          <TaskReference id={run.taskId} openTask={openTask}>Open task</TaskReference>
        )}
      </div>
    </div>
  )
}

export function RunHistory({
  entry,
  command,
  openTask,
}: {
  entry: ScheduleView
  command: Command
  openTask({ id }: { id: string }): void
}) {
  const [
    older,
    setOlder,
  ] = useState<ScheduleRun[]>([])
  const [
    before,
    setBefore,
  ] = useState(entry.before)
  const [
    error,
    setError,
  ] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const loading = useRef(false)
  const recentIds = new Set(entry.runs.map(run => run.id))
  const runs = [
    ...entry.runs,
    ...older.filter(run => !recentIds.has(run.id)),
  ]
  useEffect(
    () => {
      const sentinel = end.current

      if (!sentinel || !before || error) {
        return
      }

      const observer = new IntersectionObserver(async ([entryVisible]) => {
        if (!entryVisible?.isIntersecting || loading.current) {
          return
        }

        loading.current = true

        try {
          const receipt = await command({
            name: 'schedule',
            args: [
              '--id',
              entry.id,
              '--before',
              before,
            ],
          })
          setOlder(prior => [
            ...prior,
            ...receipt.runs as ScheduleRun[],
          ])
          setBefore(receipt.before as string | undefined)
        } catch (failure) {
          setError((failure as Error).message)
        } finally {
          loading.current = false
        }
      })
      observer.observe(sentinel)

      return () => observer.disconnect()
    },
    [
      before,
      command,
      entry.id,
      error,
    ],
  )

  return (
    <section aria-label="Recent runs"><h3 className="text-meta text-muted">Recent</h3>
      {!runs.length && <p className="py-2 text-muted">No runs yet.</p>}
      {runs.map(run => (
        <RunRow
          key={run.id}
          run={run}
          timezone={entry.timezone}
          openTask={openTask}
        />
      ))}
      {before && <div ref={end} className="py-2 text-meta text-muted">{error ? <ErrorBanner role="alert">{error}<Button onClick={() => setError('')}>Try again</Button></ErrorBanner> : 'Loading older runs…'}</div>}
    </section>
  )
}
