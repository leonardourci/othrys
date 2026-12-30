import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { motion } from 'motion/react'
import type { TitanSummary } from '#connection/server-titans.ts'
import type { Schedule } from '#schedules/model.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import type { TitanProject } from '#projects/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import { SCHEDULE_NAME, SCHEDULES_LABEL, TITAN_REMOVED } from '#schedules/names.ts'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import { shortcutLabel, useShortcut } from '#web-shared/shortcuts.ts'
import { localFields, type WallMoment } from '#web-shared/time.ts'
import { Button, Select, Switch } from '#web-shared/ui/controls.tsx'
import { ChipButton } from '#web-shared/ui/chip.tsx'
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
import { ActiveFilters, DELETED, filterKinds, FilterPicker, passes, projectName } from './filters.tsx'
import { hasRun, whenText } from './format.ts'
import { useSchedules } from './resource.ts'
import { RunHistory, type TaskWorkspaces } from './runs.tsx'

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
const HISTORY = 'history'
const VIEWS = [
  {
    id: LIST,
    label: <ViewName icon="list" name="List" />,
  },
  {
    id: CALENDAR,
    label: <ViewName icon="calendar" name="Calendar" />,
  },
  {
    id: HISTORY,
    label: <ViewName icon="log-days" name="History" />,
  },
]
const UNREADABLE = 'Unreadable schedule'
const ONLY_ONCE = [
  'It can’t be switched on again: it was set to run only once.',
  'To use it again, open it and change when it runs.',
].join(' ')

function refusalShown() {}

interface ListedSchedule {
  entry: ScheduleView
  deleted: boolean
}

const ranAt = ({ entry: { schedule } }: ListedSchedule) =>
  schedule?.when.kind === 'once' ? Date.parse(schedule.when.at) : 0

const rank = ({
  entry,
  deleted,
}: ListedSchedule) => {
  if (deleted) {
    return 2
  }

  return entry.schedule?.enabled === false ? 1 : 0
}

const titleOf = ({ entry }: ListedSchedule) => entry.schedule?.title ?? UNREADABLE

const nextAt = ({ entry: { nextRun } }: ListedSchedule) =>
  nextRun ? Date.parse(nextRun) : Number.MAX_SAFE_INTEGER

function ordered({
  rows,
  view,
}: {
  rows: ListedSchedule[]
  view: string
}): ListedSchedule[] {
  if (view === HISTORY) {
    return rows.sort((
      a,
      b,
    ) => ranAt(b) - ranAt(a))
  }

  return rows.sort((
    a,
    b,
  ) => rank(a) - rank(b) || nextAt(a) - nextAt(b) || titleOf(a).localeCompare(titleOf(b)))
}

function ScheduleSwitch({
  entry,
  toggle,
}: {
  entry: ScheduleView
  toggle(): void
}) {
  const { schedule } = entry
  const ran = hasRun({ entry })

  return schedule && (
    <Switch
      quiet
      label={`${schedule.title} on`}
      checked={schedule.enabled && !ran}
      blocked={ran ? ONLY_ONCE : undefined}
      onChange={toggle}
    />
  )
}

function Fact({
  icon,
  children,
}: {
  icon?: string
  children: ReactNode
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.25">
      {icon && <Icon name={icon} size={ICON_SIZE.badge} />}
      {children}
    </span>
  )
}

function ScheduleBlock({
  entry,
  titans,
  deleted,
  order,
  select,
  toggle,
  remove,
  ...row
}: ListedSchedule & {
  titans: ScheduleTitan[]
  order: string
  select(): void
  toggle(): void
  remove(): void
} & ReturnType<ReturnType<typeof useListSearch>['row']>) {
  const { schedule } = entry
  const title = schedule?.title ?? UNREADABLE
  const titan = titans.find(titan => titan.id === schedule?.titanId)
  const project = projectName({
    entry,
    titans,
  })
  const text = schedule?.action.kind === 'worker' ? schedule.action.instructions : schedule?.action.text
  const dimmed = deleted || schedule?.enabled === false && !hasRun({ entry }) ? 'opacity-55' : ''
  const failed = !deleted && schedule?.enabled && entry.runs[0]?.status === 'failed'

  return (
    <motion.article
      {...row}
      layout="position"
      layoutDependency={order}
      className={`rounded-card border border-line bg-raised pt-2 pr-2 pb-2.75 pl-3.5 data-marked:bg-hover ${deleted ? '' : 'cursor-pointer hover:bg-hover'}`}
      data-schedule-id={entry.id}
      onClick={select}
    >
      <div className="flex items-start gap-2.5">
        <div className={`min-w-0 flex-1 ${dimmed}`}>
          <Button className="max-w-full justify-start border-0 px-0 py-1.5 text-left font-medium wrap-anywhere enabled:hover:bg-transparent" disabled={deleted} onClick={select}>{title}</Button>
        </div>
        {!deleted && (
          <span className="contents" onClick={event => event.stopPropagation()}>
            <ScheduleSwitch entry={entry} toggle={toggle} />
            <IconButton icon="trash" label={`Delete ${title}`} onClick={remove} />
          </span>
        )}
      </div>
      <div className={`flex flex-col gap-1.25 pr-1.5 text-meta text-muted ${dimmed}`}>
        {text !== title && <p className="truncate">{text}</p>}
        <div className="flex flex-wrap gap-x-4 gap-y-0.75">
          {schedule && (
            <>
              <Fact icon={schedule.when.kind === 'once' ? 'schedules' : 'repeat'}>
                <span className="first-letter:uppercase">{deleted && 'Deleted · '}{whenText({
                  entry,
                  when: schedule.when,
                })}
                </span>
              </Fact>
              {schedule.action.kind === 'reminder' && <Fact icon={titan?.icon ?? TITAN_MARK}><span className="truncate">{titan?.name ?? schedule.titanId}</span></Fact>}
              {project && <Fact icon="project"><span className="truncate">{project}</span></Fact>}
              {schedule.action.kind === 'worker' && <Fact><AgentName choice={schedule.action} /></Fact>}
            </>
          )}
          {entry.issue && <span className="text-red">{entry.issue}</span>}
          {failed && <span className="text-red">Last run failed</span>}
        </div>
      </div>
    </motion.article>
  )
}

export function SchedulesButton({ open }: { open(): void }) {
  return (
    <IconButton
      label={SCHEDULES_LABEL}
      title={`${SCHEDULES_LABEL} ${shortcutLabel({ id: 'schedules' })}`}
      icon="schedules"
      data-ui-action="reminder"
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
  workspaces,
  openTask,
  openChat,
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
  workspaces: TaskWorkspaces
  openChat({ id }: { id: string }): unknown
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
  const [
    begin,
    setBegin,
  ] = useState<WallMoment>()
  const [
    lit,
    setLit,
  ] = useState<string>()
  const [
    near,
    setNear,
  ] = useState<WallMoment>()
  const openDraft = useRef(draftId)
  openDraft.current = draftId
  const showsDeleted = filters.includes(DELETED)
  const filterButton = useRef<HTMLButtonElement>(null)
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
    run: () => disclosureValue({
      current: shown,
      opened: true,
      closed: false,
    }) ? show() : hide(),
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
      if (!showsDeleted || !connected) {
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
      showsDeleted,
      connected,
      entries.length,
    ],
  )

  const look = ({ at }: { at: string }) => {
    if (at !== view) {
      setView(at)
      setNear(undefined)
      search.type({ query: '' })
    }
  }

  const select = ({ id }: { id?: string }) => {
    setLit(undefined)
    setSelected(id)
    setDraftId(undefined)
    setMissing('')
    setError('')
  }

  const createAt = ({ start }: { start?: WallMoment }) => {
    setBegin(start)
    setLit(undefined)
    setNear(near => start ?? near)
    setDraftId(crypto.randomUUID())
  }

  const showNew = ({
    id,
    nextRun,
  }: {
    id: string
    nextRun?: unknown
  }) => {
    if (view !== CALENDAR || typeof nextRun !== 'string' || !timezone) {
      return
    }

    const first = localFields({
      at: nextRun,
      timezone,
    })
    setPlace(({ span }) => ({
      span,
      date: first.date,
    }))
    setNear(first)
    setLit(id)
  }

  const back = () => {
    if (entry && view !== CALENDAR) {
      look({ at: hasRun({ entry }) ? HISTORY : LIST })
    }

    select({})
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
    fields: edited,
  }: {
    id: string
    fields: Partial<Schedule>
  }) => {
    const before = known.current.find(row => row.id === id)

    if (!before && id !== draftId) {
      return
    }

    const runsAgain = !!before && !!edited.when && hasRun({ entry: before })
    const fields = runsAgain ? {
      ...edited,
      enabled: true,
    } : edited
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
      const receipt = await mutate({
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

      if (!before && openDraft.current === id) {
        showNew({
          id,
          nextRun: receipt.nextRun,
        })
      }
    } catch (failure) {
      setMoving(undefined)
      throw failure
    }

    setDraftId(open => open === id ? undefined : open)
  }

  const close = () => {
    setLit(undefined)
    setMissing('')
    setDraftId(undefined)
    hide()
  }

  const task = ({ ...target }: Parameters<typeof openTask>[0]) => {
    close()
    openTask(target)
  }

  const chat = ({ id }: { id: string }) => {
    close()
    openChat({ id })
  }

  const listed = ordered({
    rows: [
      ...entries.map(entry => ({
        entry,
        deleted: false,
      })),
      ...showsDeleted ? deleted.map(entry => ({
        entry,
        deleted: true,
      })) : [],
    ].filter(({ entry }) => hasRun({ entry }) === (view === HISTORY) && passes({
      entry,
      filters,
      titans,
    })),
    view,
  })
  const order = listed.map(({ entry }) => entry.id).join()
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

  const filtering = {
    kinds: filterKinds({ titans }),
    filters,
    change: ({ filters }: { filters: string[] }) => setFilters(filters),
  }
  const ownerTitan = titans.find(titan => titan.id === owner)
  let nothing = view === HISTORY ? 'Nothing has run yet.' : 'No schedules yet.'

  if (filters.length) {
    nothing = 'No schedules match.'
  }

  let body: ReactNode

  if (draftId && timezone) {
    body = (
      <ScheduleEditor
        key={draftId}
        id={draftId}
        titanId={titanId}
        titans={titans}
        timezone={timezone}
        begin={begin}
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
        <RunHistory
          entry={entry}
          command={commandFor({ id: owner })}
          titan={ownerTitan ?? {
            id: owner,
            name: owner,
          }}
          workspaces={workspaces}
          openTask={task}
          openChat={chat}
        />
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
        filter={<FilterPicker chip button={filterButton} {...filtering} />}
        timezone={timezone}
        commandFor={commandFor}
        connected={connected}
        changes={entries}
        place={place}
        near={near}
        lit={lit}
        go={({ place }) => {
          setLit(undefined)
          setNear(undefined)
          setPlace(place)
        }}
        create={createAt}
        open={({
          id,
          at,
        }) => {
          setNear(localFields({
            at,
            timezone,
          }))
          select({ id })
        }}
        openTask={task}
      />
    )
  } else {
    body = (
      <SearchedList
        label={`Search ${view === HISTORY ? HISTORY : SCHEDULES_LABEL.toLowerCase()}`}
        search={search}
        hits={matches.length}
        beside={<FilterPicker button={filterButton} {...filtering} />}
        open={({ index }) => {
          const row = matches[index]

          if (row && !row.deleted) {
            select({ id: row.entry.id })
          }
        }}
      >
        <motion.div layoutScroll className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pt-1.5 pb-4">
          {missing && <p className="text-muted">{missing}</p>}
          {!loaded && <p className="py-1 text-muted">Loading…</p>}
          {loaded && !listed.length && <p className="py-1 text-muted">{nothing}</p>}
          {matches.map((
            {
              entry,
              deleted,
            },
            index,
          ) => (
            <ScheduleBlock
              key={entry.id}
              {...search.row({ index })}
              entry={entry}
              titans={titans}
              deleted={deleted}
              order={order}
              select={() => deleted || select({ id: entry.id })}
              toggle={() => toggle({ entry })}
              remove={() => setDeleting(entry)}
            />
          ))}
        </motion.div>
      </SearchedList>
    )
  }

  if (!shown) {
    return null
  }

  const inside = !!draftId || !!entry
  const actions = (
    <>
      {!inside && <ChipButton icon="plus" disabled={!loaded || !connected} onClick={() => createAt({})}>New</ChipButton>}
      {entry && <ScheduleSwitch entry={entry} toggle={() => toggle({ entry })} />}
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
      lead={inside && <BackToSchedules back={back} />}
      actions={actions}
      close={close}
      className="h-usage-window-height w-dialog-wide overflow-hidden"
    >
      <PendingStatus intents={schedules.intents} />
      {(error || schedules.error) && <div className="px-4 pt-2"><ErrorBanner role="alert">{error || schedules.error}</ErrorBanner></div>}
      {inside ? body : (
        <>
          <div className="flex items-end px-3 pt-1">
            <Tabs
              prefix="schedules"
              label="Schedules view"
              tabs={VIEWS}
              selected={view}
              select={({ id }) => look({ at: id })}
              divider={false}
            />
            <ActiveFilters {...filtering} showAll={() => filterButton.current?.click()} />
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
        >It stays under “Show deleted” in the filter, with its runs.
        </ConfirmDialog>
      )}
    </Dialog>
  )
}
