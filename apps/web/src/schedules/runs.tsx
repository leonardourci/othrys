import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ScheduleRunSummary } from '#schedules/model.ts'
import { needsOwner } from '#schedules/names.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import { currentState, statusLabel } from '#tasks/card-status.ts'
import { knownCards } from '#tasks/select.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import type { Command, useTitan } from '#web-connection/connection.ts'
import { markdownText } from '#web-chat/markdown-text.ts'
import { observedStatus } from '#web-tasks/observed-status.ts'
import { statusColor } from '#web-tasks/status-color.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ChipButton } from '#web-shared/ui/chip.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import type { ScheduleTitan } from './editor.tsx'
import { scheduleMoment } from './format.ts'

const LATEST_RUNS = 5
const RUN_BLOCK = 'w-full rounded-card border border-line bg-raised px-3.5 py-2.25 text-left'
type RunOutcome = Pick<ScheduleRunSummary, 'status' | 'late' | 'detail' | 'notification'>
export type TaskWorkspaces = Pick<ReturnType<typeof useTitan>['workspaces'][number], 'state' | 'navigation' | 'actions'>[]
export type OpenTask = ({
  id,
  titan,
}: {
  id: string
  titan: string
}) => void

const notifiedPerson = ({ run }: { run: RunOutcome }) => run.notification !== undefined

const wentNowhere = ({ run }: { run: RunOutcome }) => run.status === 'failed' || run.status === 'skipped'

function outcomeName({
  run,
  titanName,
}: {
  run: RunOutcome
  titanName: string
}): string {
  switch (run.status) {
    case 'failed': return 'Failed'
    case 'skipped': return 'Skipped'
    case 'pending': return 'Waiting to start'
    case 'started': return 'Started'
    case 'due': return notifiedPerson({ run }) ? 'Notified' : `${titanName} got the message`
  }
}

export function runLabel({
  run,
  titanName,
}: {
  run: RunOutcome
  titanName: string
}): string {
  const name = outcomeName({
    run,
    titanName,
  })

  if (wentNowhere({ run })) {
    return run.detail ? `${name} · ${run.detail}` : name
  }

  return run.late ? `${name} late` : name
}

export function runTone({ run }: { run: RunOutcome }) {
  if (run.status === 'failed') {
    return 'text-red'
  }

  if (run.status === 'skipped' && needsOwner(run)) {
    return 'text-gold'
  }

  return 'text-muted'
}

function taskOf({
  id,
  workspaces,
}: {
  id?: string
  workspaces: TaskWorkspaces
}) {
  for (const {
    state,
    navigation,
    actions,
  } of workspaces) {
    const card = id && knownCards({ state })[id]

    if (card) {
      const status = observedStatus({
        card,
        state,
        action: actions[card.id],
      })

      return {
        titan: navigation.titanId,
        name: statusLabel({ status }),
        tone: statusColor({
          status,
          cancelled: card.outcome?.state === 'cancelled',
        }),
        report: currentState({ card })?.text ?? card.outcome?.note,
      }
    }
  }
}

function RunFrame({
  open,
  children,
  ...props
}: {
  'data-run-id': string
  open?(): void
  children: ReactNode
}) {
  return open
    ? <Button {...props} className={`${RUN_BLOCK} enabled:hover:bg-hover`} onClick={open}>{children}</Button>
    : <div {...props} className={RUN_BLOCK}>{children}</div>
}

function RunBlock({
  run,
  timezone,
  titan,
  workspaces,
  openTask,
  openChat,
}: {
  run: ScheduleRunSummary
  timezone: string
  titan: Pick<ScheduleTitan, 'id' | 'name' | 'icon'>
  workspaces: TaskWorkspaces
  openTask: OpenTask
  openChat({ id }: { id: string }): void
}) {
  const task = wentNowhere({ run }) ? undefined : taskOf({
    id: run.taskId,
    workspaces,
  })
  const told = run.status === 'due' && !notifiedPerson({ run })
  const name = outcomeName({
    run,
    titanName: titan.name,
  })
  const report = task ? task.report : run.detail
  let open: (() => void) | undefined

  if (task) {
    open = () => openTask({
      id: run.taskId!,
      titan: task.titan,
    })
  } else if (told) {
    open = () => openChat({ id: titan.id })
  }

  return (
    <RunFrame data-run-id={run.id} open={open}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <time className="flex-1 font-medium first-letter:uppercase" dateTime={run.dueAt}>
            {scheduleMoment({
              at: run.dueAt,
              timezone,
            })}
            {run.late && <span className="font-normal text-muted">, late</span>}
          </time>
          {!told && <span className={`text-meta ${task?.tone ?? runTone({ run })}`}>{task?.name ?? name}</span>}
        </span>
        {told && (
          <span className="inline-flex items-center gap-1.25 text-meta text-muted">
            <Icon name={titan.icon ?? TITAN_MARK} size={ICON_SIZE.badge} />
            {name}
          </span>
        )}
        {report && <span className="line-clamp-3 text-meta wrap-anywhere text-muted">{markdownText({ text: report })}</span>}
      </span>
      {open && <span className="flex-none text-muted"><Icon name="chevron_right" size={ICON_SIZE.inline} /></span>}
    </RunFrame>
  )
}

export function RunHistory({
  entry,
  command,
  ...block
}: {
  entry: ScheduleView
  command: Command
} & Omit<Parameters<typeof RunBlock>[0], 'run' | 'timezone'>) {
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
    toggleFull,
  ] = useDisclosure()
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
  const more = runs.length > LATEST_RUNS || !!before && history.paged

  if (!runs.length) {
    return null
  }

  return (
    <section aria-label="Last runs" className="-mx-4 flex flex-col items-start gap-2 border-t border-line p-4 pb-0">
      <h2 className="mb-0.5 font-brand">Last runs</h2>
      {shown.map(run => (
        <RunBlock
          key={run.id}
          {...block}
          run={run}
          timezone={entry.timezone}
        />
      ))}
      {error && <ErrorBanner role="alert">{error}<Button onClick={() => setError('')}>Try again</Button></ErrorBanner>}
      {(more || full) && <ChipButton aria-expanded={full} onClick={toggleFull}>{full ? 'See latest runs' : 'See full history'}</ChipButton>}
      {full && before && !error && <div ref={end} className="py-2 text-meta text-muted">Loading older runs…</div>}
    </section>
  )
}
