import { useEffect, useState, type ReactNode } from 'react'
import { SCHEDULES_LABEL } from '#schedules/names.ts'
import type { Schedule } from '#schedules/model.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import type { TitanProject } from '#projects/model.ts'
import { LEVELS } from '#accounts/levels.ts'
import type { Command } from '#web-connection/connection.ts'
import { ComposerField } from '#web-chat/composer-field.tsx'
import { Button, Input, Select } from '#web-shared/ui/controls.tsx'
import { DateField, TimeField } from '#web-shared/ui/date-time.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { localFields, nextWholeHour, wallPassed, WEEKDAYS } from '#web-shared/time.ts'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { scheduleMoment } from './format.ts'
import { sameDefinition } from './resource.ts'

const CLOCK_WATCH_MS = 1000
const PASSED_TIME = 'That time has passed. Choose a later time.'
const REPEAT = [
  {
    value: 'once',
    label: 'Once',
  },
  {
    value: 'interval',
    label: 'Every X hours',
  },
  {
    value: 'hourly',
    label: 'Every hour',
  },
  {
    value: 'daily',
    label: 'Daily',
  },
  {
    value: 'weekdays',
    label: 'Chosen weekdays',
  },
]
const KINDS = [
  {
    value: 'reminder',
    label: 'Message the Titan',
    icon: 'send',
  },
  {
    value: 'worker',
    label: 'Start a worker',
    icon: 'agent',
  },
]

export function BackToSchedules({ back }: { back(): void }) {
  return <Button aria-label={`Back to ${SCHEDULES_LABEL}`} className="self-start p-0 text-muted" onClick={back}><Icon name="arrow_left" size={ICON_SIZE.control} />{SCHEDULES_LABEL}</Button>
}

export function ScheduleEditor({
  entry,
  id,
  titanId,
  timezone,
  command,
  projects = [],
  save,
  back,
  children,
}: {
  entry?: ScheduleView
  id: string
  titanId: string
  timezone: string
  command: Command
  projects?: TitanProject[]
  save({ schedule }: { schedule: Schedule }): Promise<unknown>
  back(): void
  children?: ReactNode
}) {
  const original = entry?.schedule
  const when = original?.when
  let local = nextWholeHour({
    now: Date.now(),
    timezone,
  })

  if (when?.kind === 'once' || when?.kind === 'interval') {
    local = localFields({
      at: when.kind === 'once' ? when.at : when.firstAt,
      timezone,
    })
  }

  let savedText = ''

  if (original?.action.kind === 'worker') {
    savedText = original.action.instructions
  } else if (original) {
    savedText = original.action.text
  }

  let savedRepeat: string = when?.kind ?? 'once'

  if (when?.kind === 'interval' && when.hours === 1) {
    savedRepeat = 'hourly'
  }

  const [
    title,
    setTitle,
  ] = useState(original?.title ?? '')
  const [
    kind,
    setKind,
  ] = useState(original?.action.kind ?? 'reminder')
  const [
    text,
    setText,
  ] = useState(savedText)
  const [
    repeat,
    setRepeat,
  ] = useState(savedRepeat)
  const [
    date,
    setDate,
  ] = useState(when?.kind === 'daily' || when?.kind === 'weekdays' ? when.firstDate : local.date)
  const [
    time,
    setTime,
  ] = useState(when?.kind === 'daily' || when?.kind === 'weekdays' ? when.time : local.time)
  const [
    hours,
    setHours,
  ] = useState(String(when?.kind === 'interval' ? when.hours : 4))
  const [
    days,
    setDays,
  ] = useState(when?.kind === 'weekdays' ? when.days : [
    1,
    2,
    3,
    4,
    5,
  ])
  const [
    project,
    setProject,
  ] = useState(original?.action.kind === 'worker' ? original.action.project ?? '' : '')
  const [
    level,
    setLevel,
  ] = useState(original?.action.kind === 'worker' ? original.action.level ?? '' : '')
  const [
    error,
    setError,
  ] = useState('')
  const [
    commit,
    setCommit,
  ] = useState(false)
  const [
    retimed,
    setRetimed,
  ] = useState(!original)
  const [
    chosen,
    setChosen,
  ] = useState(false)
  const [
    passed,
    setPassed,
  ] = useState(false)
  let draftHours: number | undefined

  if (repeat === 'hourly') {
    draftHours = 1
  } else if (repeat === 'interval') {
    draftHours = Number(hours)
  }

  const draft = JSON.stringify({
    kind: repeat === 'hourly' ? 'interval' : repeat,
    date,
    time,
    hours: draftHours,
    days: repeat === 'weekdays' ? days : undefined,
  })
  const [
    preview,
    setPreview,
  ] = useState<{
    draft: string
    when?: Schedule['when']
    nextRun?: string
    error?: string
  }>()
  useEffect(
    () => {
      if (!retimed) {
        return
      }

      let current = true
      void command({
        name: 'schedule',
        args: [
          '--preview',
          draft,
        ],
      }).then(receipt => {
        if (current) {
          setPreview({
            draft,
            when: receipt.when as Schedule['when'],
            nextRun: receipt.nextRun as string | undefined,
          })
        }
      })
        .catch(failure => {
          if (current) {
            setPreview({
              draft,
              error: (failure as Error).message,
            })
          }
        })

      return () => {
        current = false
      }
    },
    [
      command,
      draft,
      retimed,
    ],
  )
  useEffect(
    () => {
      const watch = () => {
        const now = Date.now()
        let over = false

        if (repeat === 'once') {
          const resolved = preview?.draft === draft && preview.when?.kind === 'once' ? preview.when.at : undefined
          over = resolved ? Date.parse(resolved) <= now : wallPassed({
            date,
            time,
            now,
            timezone,
          })
        }

        if (over && !original && !chosen) {
          const next = nextWholeHour({
            now,
            timezone,
          })
          setDate(next.date)
          setTime(next.time)
          setPassed(false)

          return
        }

        setPassed(over && chosen)
      }

      watch()
      const timer = setInterval(
        watch,
        CLOCK_WATCH_MS,
      )

      return () => clearInterval(timer)
    },
    [
      repeat,
      date,
      time,
      timezone,
      original,
      chosen,
      draft,
      preview,
    ],
  )
  const ready = !retimed || preview?.draft === draft && !!preview.when
  const previewCurrent = retimed && preview?.draft === draft
  let next = entry?.nextRun

  if (retimed) {
    next = previewCurrent ? preview.nextRun : undefined
  }

  const previewError = previewCurrent ? preview.error : undefined
  const filled = !!text.trim() && (kind !== 'worker' || !!title.trim())

  const definition = (): Schedule | undefined => {
    const timing = retimed ? preview?.when : original?.when

    if (!ready || !timing || !filled) {
      return
    }

    let savedTitle = text.trim()

    if (kind === 'worker') {
      savedTitle = title.trim()
    } else if (original?.action.kind === 'reminder' && text === original.action.text) {
      savedTitle = original.title
    }

    return {
      ...original,
      id,
      titanId: original?.titanId ?? titanId,
      enabled: original?.enabled ?? true,
      title: savedTitle,
      when: timing,
      action: kind === 'worker' ? {
        kind,
        instructions: text,
        project: project || undefined,
        level: level || undefined,
        agent: original?.action.kind === 'worker' ? original.action.agent : undefined,
      } : {
        kind: 'reminder',
        text,
      },
    }
  }

  const persist = async () => {
    if (passed) {
      return
    }

    const schedule = definition()

    if (!schedule) {
      setError(previewError ?? (kind === 'worker' ? 'Enter a title, instructions and valid time' : 'Enter a message and valid time'))

      return
    }

    setError('')

    if (original && sameDefinition({
      left: original,
      right: schedule,
    })) {
      return
    }

    const accepted = await save({ schedule }).then(
      () => true,
      () => false,
    )

    if (accepted) {
      setChosen(false)
    }
  }

  useEffect(
    () => {
      if (!original || !commit) {
        return
      }

      if (previewError) {
        setCommit(false)

        return
      }

      if (ready) {
        setCommit(false)
        void persist()
      }
    },
    [
      commit,
      ready,
      preview,
      previewError,
    ],
  )

  const changedTime = ({ apply }: { apply(): void }) => {
    apply()
    setRetimed(true)

    if (original) {
      setCommit(true)
    }
  }

  const commitEdit = () => {
    if (original) {
      setCommit(true)
    }
  }

  const projectOptions = [
    {
      value: '',
      label: 'No project',
    },
    ...projects.filter(project => !project.detached).map(project => ({
      value: project.path ?? project.name,
      label: project.name,
    })),
  ]

  if (project && !projectOptions.some(option => option.value === project)) {
    projectOptions.push({
      value: project,
      label: project,
    })
  }

  const levelOptions = [
    {
      value: '',
      label: 'Workspace default',
    },
    ...LEVELS.map(value => ({
      value,
      label: `${value.slice(
        0,
        1,
      ).toUpperCase()}${value.slice(1)}`,
    })),
  ]
  const messageLabel = kind === 'worker' ? 'Instructions' : 'Message to the Titan'

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <div className="flex flex-col gap-4">
          <BackToSchedules back={back} />
          <Segmented
            label="Schedule kind"
            value={kind}
            options={KINDS}
            onChange={({ value }) => {
              setKind(value as typeof kind)
              commitEdit()
            }}
          />
          <div className="flex flex-col gap-2">
            {kind === 'worker' && (
              <Input
                aria-label="Schedule title"
                placeholder="Title"
                value={title}
                onChange={event => setTitle(event.target.value)}
                onBlur={commitEdit}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    event.currentTarget.blur()
                  }
                }}
              />
            )}
            {kind === 'worker' && <span className="text-muted">Instructions</span>}
            <ComposerField
              label={messageLabel}
              placeholder={kind === 'reminder' ? messageLabel : undefined}
              value={text}
              change={({ text }) => setText(text)}
              onBlur={commitEdit}
            />
          </div>
          <div className="flex flex-wrap items-start gap-3">
            <span className="w-20 shrink-0 pt-1.5 text-muted">Repeat</span>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Select
                label="Repeat"
                value={repeat}
                options={REPEAT}
                onChange={({ value }) => changedTime({ apply: () => setRepeat(value) })}
              />
              {repeat === 'interval' && (
                <label className="flex items-center gap-2">Every <Input
                  aria-label="Interval hours"
                  className="w-16"
                  inputMode="numeric"
                  value={hours}
                  onChange={event => {
                    setHours(event.target.value)
                    setRetimed(true)
                  }}
                  onBlur={commitEdit}
                /> hours
                </label>
              )}
              {repeat === 'weekdays' && (
                <div role="group" aria-label="Weekdays" className="flex flex-wrap gap-0.5">{WEEKDAYS.map((
                  day,
                  index,
                ) => (
                  <Button
                    key={day}
                    aria-label={day}
                    aria-pressed={days.includes(index)}
                    variant={days.includes(index) ? 'primary' : 'quiet'}
                    onClick={() => changedTime({
                      apply: () => setDays(days.includes(index)
                        ? days.filter(day => day !== index) : [
                          ...days,
                          index,
                        ].sort()),
                    })}
                  >{day.slice(
                      0,
                      1,
                    )}
                  </Button>
                ))}
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-start gap-3">
            <span className="w-20 shrink-0 pt-1.5 text-muted">{repeat === 'once' ? 'When' : 'First run'}</span>
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <DateField
                  value={date}
                  timezone={timezone}
                  change={({ value }) => changedTime({
                    apply: () => {
                      setDate(value)
                      setChosen(true)
                    },
                  })}
                />
                <TimeField
                  value={time}
                  timezone={timezone}
                  change={({ value }) => {
                    setTime(value)
                    setChosen(true)
                    setRetimed(true)
                  }}
                  commit={commitEdit}
                />
                <span className="min-w-0 text-meta wrap-anywhere text-muted">{timezone}</span>
              </div>
              {(passed || previewError) && <p className="text-meta text-red" role="alert">{passed ? PASSED_TIME : previewError}</p>}
            </div>
          </div>
          {kind === 'worker' && (
            <div className="flex flex-wrap items-start gap-3">
              <span className="w-20 shrink-0 pt-1.5 text-muted">Project</span>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Select
                  label="Project"
                  value={project}
                  options={projectOptions}
                  onChange={({ value }) => {
                    setProject(value)
                    commitEdit()
                  }}
                />
              </div>
            </div>
          )}
          {kind === 'worker' && (
            <div className="flex flex-wrap items-start gap-3">
              <span className="w-20 shrink-0 pt-1.5 text-muted">Agent</span>
              <div className="min-w-0 flex-1">
                <Select
                  label="Agent"
                  value={level}
                  options={levelOptions}
                  onChange={({ value }) => {
                    setLevel(value)
                    commitEdit()
                  }}
                />
              </div>
            </div>
          )}
          {error && <ErrorBanner role="alert">{error}</ErrorBanner>}
          {children}
        </div>
      </div>
      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-4 py-3">
        <div className="min-w-0">
          <div className="text-meta text-muted">Next</div>
          <div>{ready ? scheduleMoment({
            at: next,
            timezone,
          }) : 'Checking…'}
          </div>
        </div>
        {!original && (
          <Button
            variant="primary"
            disabled={!ready || !filled || passed}
            onClick={() => void persist()}
          >Add
          </Button>
        )}
      </footer>
    </>
  )
}
