import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { TitanSummary } from '#connection/server-titans.ts'
import type { Schedule } from '#schedules/model.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import type { TitanProject } from '#projects/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { SCHEDULE_NAME, SCHEDULES_LABEL, TITAN_REMOVED } from '#schedules/names.ts'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import { shortcutLabel, useShortcut } from '#web-shared/shortcuts.ts'
import { Button, Select, Switch } from '#web-shared/ui/controls.tsx'
import { Chip, ChipButton, ChipList } from '#web-shared/ui/chip.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { ConfirmDialog } from '#web-shared/ui/confirm-dialog.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { PendingStatus } from '#web-shared/ui/pending-status.tsx'
import { SearchedList, useListSearch } from '#web-shared/ui/searched-list.tsx'
import { panelId, tabId, Tabs } from '#web-shared/ui/tabs.tsx'
import { AgentName } from './agent-chip.tsx'
import { BackToSchedules, ScheduleEditor, type ScheduleTitan } from './editor.tsx'
import { ScheduleCalendar, type CalendarPlace } from './calendar.tsx'
import { filterOptions, FilterPicker, FilterPills, passes, PAST, projectName } from './filters.tsx'
import { repeatText, scheduleMoment } from './format.ts'
import { useSchedules } from './resource.ts'
import { runLabel, RunHistory, runTone } from './runs.tsx'

function ViewName({
  icon,
  name,
}: {
  icon: string
  name: string
}) {
  return (
    <span className="inline-flex items-center gap-1.5 py-1">
      <Icon name={icon} size={ICON_SIZE.inline} />
      {name}
    </span>
  )
}

const LIST = 'list'
const CALENDAR = 'calendar'
const VIEWS = [
  {
    id: LIST,
    label: <ViewName icon="list" name="List" />,
  },
  {
    id: CALENDAR,
    label: <ViewName icon="calendar" name="Calendar" />,
  },
]

function refusalShown() {}

const finished = ({ entry }: { entry: ScheduleView }) => !entry.issue && !entry.nextRun
  && entry.schedule?.when.kind === 'once' && !!entry.runs.length

function NextRun({
  entry,
  deleted,
}: {
  entry: ScheduleView
  deleted: boolean
}) {
  const [last] = entry.runs
  const notable = last && (last.late || last.status === 'skipped' || last.status === 'failed')
  let next = scheduleMoment({
    at: entry.nextRun,
    timezone: entry.timezone,
  })

  if (deleted) {
    next = 'Deleted'
  } else if (!entry.schedule?.enabled) {
    next = 'Off'
  } else if (finished({ entry })) {
    next = 'Finished'
  }

  return (
    <div className="flex flex-none flex-col items-end max-phone:col-start-1 max-phone:row-start-2 max-phone:flex-row max-phone:gap-2">
      <p className="first-letter:uppercase">{next}</p>
      {entry.issue && <span className="text-meta text-red">{entry.issue}</span>}
      {!entry.issue && notable && <span className={`text-meta ${runTone({ run: last })}`}>{runLabel({ run: last })}</span>}
    </div>
  )
}

function ScheduleRow({
  entry,
  titans,
  deleted,
  select,
  toggle,
  remove,
}: {
  entry: ScheduleView
  titans: ScheduleTitan[]
  deleted: boolean
  select(): void
  toggle(): void
  remove(): void
}) {
  const { schedule } = entry
  const title = schedule?.title ?? 'Unreadable schedule'
  const titan = titans.find(titan => titan.id === schedule?.titanId)
  const project = projectName({
    entry,
    titans,
  })
  const text = schedule?.action.kind === 'worker' ? schedule.action.instructions : schedule?.action.text
  const quiet = deleted || !schedule?.enabled || finished({ entry })

  return (
    <article
      className="grid cursor-pointer grid-cols-schedule-row items-center gap-3 px-4 py-3 hover:bg-hover max-phone:grid-cols-schedule-row-phone max-phone:gap-y-1"
      data-schedule-id={entry.id}
      onClick={select}
    >
      <div className={`min-w-0 ${quiet ? 'opacity-55' : ''}`}>
        <Button className="min-h-0 max-w-full justify-start p-0 text-left font-medium enabled:hover:bg-transparent" onClick={select}><span className="truncate">{title}</span></Button>
        {text !== title && <p className="truncate text-meta text-muted">{text}</p>}
        {schedule && (
          <ChipList className="mt-1.5">
            <Chip icon="repeat">{repeatText({ when: schedule.when })}</Chip>
            {schedule.action.kind === 'reminder' && <Chip icon={titan?.icon ?? 'titan'}>{titan?.name ?? schedule.titanId}</Chip>}
            {project && <Chip icon="project">{project}</Chip>}
            {schedule.action.kind === 'worker' && <Chip><AgentName choice={schedule.action} /></Chip>}
          </ChipList>
        )}
      </div>
      <NextRun entry={entry} deleted={deleted} />
      <span className="contents" onClick={event => event.stopPropagation()}>
        {schedule && !deleted ? (
          <Switch
            quiet
            label={`${title} on`}
            checked={schedule.enabled}
            onChange={toggle}
          />
        ) : <span />}
        {deleted ? <span /> : <IconButton icon="trash" label={`Delete ${title}`} onClick={remove} />}
      </span>
    </article>
  )
}

export function SchedulesButton({ open }: { open(): void }) {
  return (
    <IconButton
      label={SCHEDULES_LABEL}
      title={`${SCHEDULES_LABEL} ${shortcutLabel({ id: 'schedules' })}`}
      icon="reminder"
      onClick={open}
    />
  )
}

export function Schedules({
  titanId,
  commandFor,
  connected,
  active,
  shown,
  show,
  hide,
  projects = [],
  titans: summaries,
  openTask,
}: {
  titanId: string
  commandFor({ id }: { id: string }): Command
  connected: boolean
  active: boolean
  shown: boolean
  show(): void
  hide(): void
  projects?: TitanProject[]
  titans: TitanSummary[]
  openTask({
    titan,
    id,
  }: {
    titan: string
    id: string
  }): unknown
}) {
  const titans: ScheduleTitan[] = summaries.map(titan => ({
    ...titan,
    projects: titan.id === titanId ? projects.filter(project => !project.detached) : titan.projects,
  }))
  const schedules = useSchedules({
    titanId,
    titanIds: summaries.map(titan => titan.id),
    commandFor,
    connected,
  })
  const {
    loaded,
    timezone,
  } = schedules
  // Between two Titans an entry is on neither page, and its editor must stay open.
  const [
    moving,
    setMoving,
  ] = useState<ScheduleView>()
  const arrived = !!moving && schedules.entries.some(row => row.id === moving.id
    && row.schedule?.titanId === moving.schedule?.titanId)
  const between = moving && !schedules.entries.some(row => row.id === moving.id)
  const entries = between ? [
    ...schedules.entries,
    moving,
  ] : schedules.entries
  const known = useRef(entries)
  known.current = entries
  const command = commandFor({ id: titanId })
  const [
    selected,
    setSelected,
  ] = useState<string>()
  const [
    draftId,
    setDraftId,
  ] = useState<string>()
  const [
    missing,
    setMissing,
  ] = useState('')
  const [
    error,
    setError,
  ] = useState('')
  const [
    deleting,
    setDeleting,
  ] = useState<ScheduleView>()
  const [
    filters,
    setFilters,
  ] = useState<string[]>([])
  const [
    deleted,
    setDeleted,
  ] = useState<ScheduleView[]>([])
  const [
    view,
    setView,
  ] = useState(LIST)
  const [
    place,
    setPlace,
  ] = useState<CalendarPlace>({ span: 'week' })
  const past = filters.includes(PAST)
  const search = useListSearch()
  const entry = entries.find(row => row.id === selected)

  const ownerOf = ({ entry }: { entry?: ScheduleView }) => {
    const titanRemoved = entry?.issue === TITAN_REMOVED

    return titanRemoved || !entry?.schedule ? titanId : entry.schedule.titanId
  }

  const owner = ownerOf({ entry })
  const route = `${location.pathname}${location.search}`

  useShortcut({
    id: 'schedules',
    enabled: active,
    run: show,
  })
  useEffect(
    () => {
      if (!active || !connected || !loaded) {
        return
      }

      const url = new URL(location.href)
      const id = url.searchParams.get('schedule')

      if (!id) {
        return
      }

      const listed = entries.some(row => row.id === id)
      show()
      setDraftId(undefined)
      setSelected(listed ? id : undefined)
      setMissing(listed ? '' : 'This schedule is no longer available.')
      url.searchParams.delete('schedule')
      history.replaceState(
        history.state,
        '',
        url,
      )
    },
    [
      route,
      active,
      connected,
      loaded,
      entries,
    ],
  )
  useEffect(
    () => {
      if (arrived) {
        setMoving(undefined)
      }
    },
    [arrived],
  )
  useEffect(
    () => {
      if (!past || !connected) {
        return
      }

      let current = true

      for (const { id } of summaries) {
        void commandFor({ id })({
          name: 'schedule',
          args: ['--deleted'],
        }).then(receipt => {
          if (current) {
            setDeleted(shown => [
              ...shown.filter(entry => entry.schedule?.titanId !== id),
              ...receipt.deleted as ScheduleView[],
            ])
          }
        })
          .catch((failure: Error) => setError(failure.message))
      }

      return () => {
        current = false
      }
    },
    [
      past,
      connected,
      entries.length,
    ],
  )

  const select = ({ id }: { id?: string }) => {
    setSelected(id)
    setDraftId(undefined)
    setMissing('')
    setError('')
  }

  const mutate = async ({ ...change }: Parameters<typeof schedules.mutate>[0]) => {
    try {
      setError('')

      return await schedules.mutate(change)
    } catch (failure) {
      setError((failure as Error).message)
      throw failure
    }
  }

  const toggle = ({ entry }: { entry: ScheduleView }) => {
    const enabled = !entry.schedule?.enabled
    void mutate({
      owner: ownerOf({ entry }),
      args: [
        '--enabled',
        enabled ? 'on' : 'off',
      ],
      patch: {
        id: entry.id,
        enabled,
      },
    }).catch(refusalShown)
  }

  const move = ({
    entry,
    to,
  }: {
    entry: ScheduleView
    to: string
  }) => mutate({
    owner: ownerOf({ entry }),
    args: [
      '--move-to',
      to,
    ],
    patch: {
      id: entry.id,
      deleted: true,
    },
  })

  const save = async ({
    id,
    fields,
  }: {
    id: string
    fields: Partial<Schedule>
  }) => {
    const before = known.current.find(row => row.id === id)

    if (!before && id !== draftId) {
      return
    }

    const schedule = {
      id,
      ...before?.schedule,
      ...fields,
    } as Schedule
    const owner = before ? ownerOf({ entry: before }) : schedule.titanId
    const moves = owner !== schedule.titanId

    if (before && moves) {
      setMoving({
        ...before,
        schedule,
      })
    }

    try {
      await mutate({
        owner,
        args: [
          before ? '--change' : '--save',
          JSON.stringify(fields),
        ],
        patch: moves ? {
          id,
          deleted: true,
        } : {
          id,
          schedule,
        },
      })
    } catch (failure) {
      setMoving(undefined)
      throw failure
    }

    setDraftId(open => open === id ? undefined : open)
  }

  const close = () => {
    setMissing('')
    setDraftId(undefined)
    hide()
  }

  const task = ({
    id,
    titan = owner,
  }: {
    id: string
    titan?: string
  }) => {
    close()
    openTask({
      titan,
      id,
    })
  }

  const listed = [
    ...entries.filter(entry => past || !finished({ entry })).map(entry => ({
      entry,
      deleted: false,
    })),
    ...past ? deleted.map(entry => ({
      entry,
      deleted: true,
    })) : [],
  ].filter(({ entry }) => passes({
    entry,
    filters,
    titans,
  }))
  const matches = filterRows({
    rows: listed.map(row => prepareRow({
      item: {
        ...row,
        title: row.entry.schedule?.title ?? row.entry.id,
      },
      fallback: row.entry.issue,
    })),
    query: search.query,
  }).map(match => match.row.item)

  let body: ReactNode

  if (draftId && timezone) {
    body = (
      <ScheduleEditor
        key={draftId}
        id={draftId}
        titanId={titanId}
        titans={titans}
        timezone={timezone}
        command={command}
        save={({ fields }) => save({
          id: draftId,
          fields,
        })}
      />
    )
  } else if (entry?.schedule && entry.issue !== TITAN_REMOVED && timezone) {
    body = (
      <ScheduleEditor
        key={`${entry.id}:${timezone}`}
        id={entry.id}
        titanId={owner}
        titans={titans}
        timezone={timezone}
        entry={entry}
        command={commandFor({ id: owner })}
        save={({ fields }) => save({
          id: entry.id,
          fields,
        })}
      >
        {entry.issue && <ErrorBanner role="alert">{entry.issue}</ErrorBanner>}
        <RunHistory entry={entry} command={commandFor({ id: owner })} openTask={task} />
      </ScheduleEditor>
    )
  } else if (entry) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-start gap-3 overflow-y-auto p-4">
        <p className="text-red">{entry.issue}</p>
        {entry.schedule && (
          <Select
            label="Move to Titan"
            value=""
            options={titans.map(titan => ({
              value: titan.id,
              label: titan.name,
              icon: titan.icon,
            }))}
            onChange={({ value }) => void move({
              entry,
              to: value,
            }).then(() => select({}))
              .catch(refusalShown)}
          />
        )}
      </div>
    )
  } else if (view === CALENDAR && timezone) {
    body = (
      <ScheduleCalendar
        titans={titans}
        filters={filters}
        timezone={timezone}
        commandFor={commandFor}
        connected={connected}
        changes={entries}
        place={place}
        go={({ place }) => setPlace(place)}
        open={select}
        openTask={task}
      />
    )
  } else {
    body = (
      <SearchedList
        label={`Search ${SCHEDULES_LABEL.toLowerCase()}`}
        search={search}
        hits={matches.length}
        open={({ index }) => {
          const row = matches[index]

          if (row && !row.deleted) {
            select({ id: row.entry.id })
          }
        }}
      >
        <div className="min-h-0 flex-1 overflow-y-auto">
          {missing && <p className="px-4 pt-3 text-muted">{missing}</p>}
          {!loaded && <p className="p-4 text-muted">Loading…</p>}
          {loaded && !listed.length && <p className="p-4 text-muted">{filters.length ? 'No schedules match.' : 'No schedules yet.'}</p>}
          {matches.map((
            {
              entry,
              deleted,
            },
            index,
          ) => (
            <div key={entry.id} className="border-b border-line last:border-0" {...search.row({ index })}>
              <ScheduleRow
                entry={entry}
                titans={titans}
                deleted={deleted}
                select={() => deleted || select({ id: entry.id })}
                toggle={() => toggle({ entry })}
                remove={() => setDeleting(entry)}
              />
            </div>
          ))}
        </div>
      </SearchedList>
    )
  }

  if (!shown) {
    return null
  }

  const inside = !!draftId || !!entry
  const filtering = {
    options: filterOptions({ titans }),
    filters,
    change: ({ filters }: { filters: string[] }) => setFilters(filters),
  }
  const actions = (
    <>
      {!inside && <FilterPicker {...filtering} />}
      {!inside && <ChipButton icon="plus" disabled={!loaded || !connected} onClick={() => setDraftId(crypto.randomUUID())}>New</ChipButton>}
      {entry?.schedule && (
        <Switch
          quiet
          label={`${entry.schedule.title} on`}
          checked={entry.schedule.enabled}
          onChange={() => toggle({ entry })}
        />
      )}
      {entry && (
        <IconButton
          size="small"
          icon="trash"
          label={`Delete ${entry.schedule?.title ?? SCHEDULE_NAME}`}
          onClick={() => setDeleting(entry)}
        />
      )}
    </>
  )

  return (
    <Dialog
      divider
      title={draftId ? `New ${SCHEDULE_NAME}` : SCHEDULES_LABEL}
      lead={inside && <BackToSchedules back={() => select({})} />}
      actions={actions}
      close={close}
      className="h-usage-window-height w-dialog-wide overflow-hidden"
    >
      <PendingStatus intents={schedules.intents} />
      {(error || schedules.error) && <div className="px-4 pt-2"><ErrorBanner role="alert">{error || schedules.error}</ErrorBanner></div>}
      {inside ? body : (
        <>
          <div className="px-3 pt-1">
            <Tabs
              prefix="schedules"
              label="Schedules view"
              tabs={VIEWS}
              selected={view}
              select={({ id }) => setView(id)}
              divider={false}
            />
          </div>
          <div
            role="tabpanel"
            id={panelId({
              prefix: 'schedules',
              id: view,
            })}
            aria-labelledby={tabId({
              prefix: 'schedules',
              id: view,
            })}
            className="flex min-h-0 flex-1 flex-col border-t border-line"
          >
            <FilterPills {...filtering} />
            {body}
          </div>
        </>
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.schedule?.title ?? SCHEDULE_NAME}?`}
          confirm="Delete"
          close={() => setDeleting(undefined)}
          onConfirm={() => {
            void mutate({
              owner: ownerOf({ entry: deleting }),
              args: ['--delete'],
              patch: {
                id: deleting.id,
                deleted: true,
              },
            }).then(() => {
              setMoving(undefined)
              select({})
            })
              .catch(refusalShown)
          }}
        >It stays under “Finished and deleted”, with its runs.
        </ConfirmDialog>
      )}
    </Dialog>
  )
}
