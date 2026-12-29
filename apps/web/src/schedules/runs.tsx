import { useEffect, useRef, useState } from 'react'
import type { ScheduleRunSummary } from '#schedules/model.ts'
import { needsOwner } from '#schedules/names.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import type { Command } from '#web-connection/connection.ts'
import { TaskReference } from '#web-tasks/task-reference.tsx'
import { ChipButton } from '#web-shared/ui/chip.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { scheduleMoment } from './format.ts'

const LATEST_RUNS = 5
type RunOutcome = Pick<ScheduleRunSummary, 'status' | 'late' | 'detail' | 'notification'>

export function runLabel({ run }: { run: RunOutcome }) {
  if (run.status === 'failed' || run.status === 'skipped') {
    const outcome = run.status === 'failed' ? 'Failed' : 'Skipped'

    return run.detail ? `${outcome} · ${run.detail}` : outcome
  }

  if (run.status === 'pending') {
    return 'Waiting to start'
  }

  if (run.status === 'due') {
    // Runs from when a reminder was a notification for the person.
    if (run.notification) {
      return run.late ? 'Notified late' : 'Notified'
    }

    return run.late ? 'Sent late' : 'Sent'
  }

  return run.late ? 'Started late' : 'Started'
}

export function runTone({ run }: { run?: RunOutcome }) {
  if (run?.status === 'failed') {
    return 'text-red'
  }

  if (run?.status === 'skipped' && needsOwner(run)) {
    return 'text-gold'
  }

  return 'text-muted'
}

function RunRow({
  run,
  timezone,
  openTask,
}: {
  run: ScheduleRunSummary
  timezone: string
  openTask({ id }: { id: string }): void
}) {
  const tone = runTone({ run })

  return (
    <div className="flex items-start gap-3 border-b border-line py-2.5 last:border-0" data-run-id={run.id}>
      <time className="inline-block shrink-0 text-meta text-muted first-letter:uppercase" dateTime={run.dueAt}>{scheduleMoment({
        at: run.dueAt,
        timezone,
      })}
      </time>
      <div className="min-w-0 flex-1 wrap-anywhere"><div className={tone}>{runLabel({ run })}</div>
        {run.late && (
          <div className="text-meta text-muted">Late · recorded {scheduleMoment({
            at: run.recordedAt,
            timezone,
          })}
          </div>
        )}
        {run.taskId && (
          <TaskReference icon="agent" id={run.taskId} openTask={openTask}>Open task</TaskReference>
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
  const [
    full,
    setFull,
  ] = useState(false)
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
      paged: history.paged && overlaps,
    })
  }

  const {
    runs,
    before,
  } = history
  useEffect(
    () => {
      if (!before || error) {
        return
      }

      const load = async () => {
        if (loading.current) {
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
              ...receipt.runs as ScheduleRunSummary[],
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
              paged: prior.before === before || prior.paged,
            }
          })
        } catch (failure) {
          setError((failure as Error).message)
        } finally {
          loading.current = false
        }
      }

      const observer = new IntersectionObserver(([entryVisible]) => {
        if (entryVisible?.isIntersecting) {
          void load()
        }
      })

      if (end.current) {
        observer.observe(end.current)
      }

      if (!history.paged) {
        void load()
      }

      return () => observer.disconnect()
    },
    [
      before,
      command,
      entry.id,
      history.runs,
      history.paged,
      error,
      full,
    ],
  )

  const shown = full ? runs : runs.slice(
    0,
    LATEST_RUNS,
  )
  const more = !full && (runs.length > LATEST_RUNS || !!before && history.paged)

  return (
    <section aria-label="Runs" className="border-t border-line">
      {entry.nextRun && (
        <div className="flex items-start gap-3 border-b border-line py-2.5">
          <time className="inline-block shrink-0 text-meta text-muted first-letter:uppercase" dateTime={entry.nextRun}>{scheduleMoment({
            at: entry.nextRun,
            timezone: entry.timezone,
          })}
          </time>
          <span className="text-muted">Next</span>
        </div>
      )}
      {shown.map(run => (
        <RunRow
          key={run.id}
          run={run}
          timezone={entry.timezone}
          openTask={openTask}
        />
      ))}
      {error && <ErrorBanner role="alert">{error}<Button onClick={() => setError('')}>Try again</Button></ErrorBanner>}
      {more && <ChipButton className="mt-3" onClick={() => setFull(true)}>See full history</ChipButton>}
      {full && before && !error && <div ref={end} className="py-2 text-meta text-muted">Loading older runs…</div>}
    </section>
  )
}
