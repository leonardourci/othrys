import { useEffect, useRef, useState } from 'react'
import type { ScheduleRun } from '#schedules/model.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import type { Command } from '#web-connection/connection.ts'
import { TaskReference } from '#web-tasks/task-reference.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { scheduleMoment } from './format.ts'

export function runLabel({ run }: { run: ScheduleRun }) {
  if (run.status === 'failed' || run.status === 'skipped') {
    return run.detail ? `${run.status === 'failed' ? 'Failed' : 'Skipped'} · ${run.detail}` : run.status === 'failed' ? 'Failed' : 'Skipped'
  }

  if (run.status === 'pending') {
    return 'Waiting to start'
  }

  if (run.status === 'due') {
    if (run.late) {
      return 'Reminder due late'
    }

    return run.notification === 'held' ? 'Notification held' : 'Notification queued'
  }

  if (run.late) {
    return run.detail ? `Started late · ${run.detail}` : 'Started late'
  }

  return 'Started'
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
  let tone = 'text-muted'

  if (run.status === 'failed') {
    tone = 'text-red'
  } else if (run.status === 'skipped') {
    tone = 'text-gold'
  }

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
        {run.detail && !run.late && run.status !== 'failed' && run.status !== 'skipped' && <p className="text-meta text-muted">{run.detail}</p>}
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
    history,
    setHistory,
  ] = useState({
    head: entry.runs,
    runs: entry.runs,
    before: entry.before,
    paged: false,
  })
  const [
    error,
    setError,
  ] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const loading = useRef(false)

  if (history.head !== entry.runs) {
    const currentIds = new Set(entry.runs.map(run => run.id))
    const runs = [
      ...entry.runs,
      ...history.runs.filter(run => !currentIds.has(run.id)),
    ]
    const priorIds = new Set(history.head.map(run => run.id))
    const overlaps = entry.runs.some(run => priorIds.has(run.id))
    let before = history.before

    if (!overlaps || !history.paged && !before) {
      before = entry.before
    }

    setHistory({
      ...history,
      head: entry.runs,
      runs,
      before,
    })
  }

  const {
    runs,
    before,
  } = history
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
          setHistory(prior => {
            const boundary = prior.runs.findIndex(run => run.id === before) + 1
            const rows = [
              ...prior.runs.slice(
                0,
                boundary,
              ),
              ...receipt.runs as ScheduleRun[],
              ...prior.runs.slice(boundary),
            ]
            const known = new Set<string>()
            const runs = rows.filter(run => {
              if (known.has(run.id)) {
                return false
              }

              known.add(run.id)

              return true
            })
            let cursor = prior.before

            if (prior.before === before) {
              cursor = receipt.before as string | undefined
            }

            return {
              ...prior,
              runs,
              before: cursor,
              paged: true,
            }
          })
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
      history.runs,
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
