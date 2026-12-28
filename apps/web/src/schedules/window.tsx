import { useEffect, useRef, useState } from 'react'
import type { Schedule } from '#schedules/model.ts'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import type { TitanProject } from '#projects/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { SCHEDULE_NAME, SCHEDULES_LABEL, TITAN_REMOVED } from '#schedules/names.ts'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import { shortcutLabel, useShortcut } from '#web-shared/shortcuts.ts'
import { Button, Select } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { ConfirmDialog } from '#web-shared/ui/confirm-dialog.tsx'
import { ContextMenu } from '#web-shared/ui/menu.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { PendingStatus } from '#web-shared/ui/pending-status.tsx'
import { SearchedList, useListSearch } from '#web-shared/ui/searched-list.tsx'
import { ScheduleEditor } from './editor.tsx'
import { useSchedules } from './resource.ts'
import { runLabel, RunHistory, RunRow } from './runs.tsx'
import { calendarDay } from '#web-shared/time.ts'
import { TaskReference } from '#web-tasks/task-reference.tsx'
import { repeatText } from './format.ts'

const NAME = SCHEDULES_LABEL
const RECENT = 5

function refusalShown() {}

function ScheduleMenu({
  entry,
  edit,
  change,
  remove,
}: {
  entry: ScheduleView
  edit(): void
  change(): void
  remove(): void
}) {
  const [
    open,
    setOpen,
  ] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)

  return (
    <>
      <IconButton
        ref={anchor}
        label={`Actions for ${entry.schedule?.title ?? entry.id}`}
        icon="more"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      />
      {open && (
        <ContextMenu label="Schedule actions" anchor={anchor} close={() => setOpen(false)}>
          {entry.schedule && <><Button role="menuitem" onClick={change}>{entry.schedule.enabled ? 'Turn off' : 'Turn on'}</Button><Button role="menuitem" onClick={edit}>Change</Button></>}
          <Button role="menuitem" onClick={remove}>Delete</Button>
        </ContextMenu>
      )}
    </>
  )
}

function ScheduleRow({
  entry,
  select,
  toggle,
  remove,
  openTask,
}: {
  entry: ScheduleView
  openTask({ id }: { id: string }): void
  select(): void
  toggle(): void
  remove(): void
}) {
  const schedule = entry.schedule
  const last = entry.runs[0]
  const icon = schedule?.action.kind === 'worker' ? 'agent' : 'bell'

  const outcome = last && (last.late || last.status === 'skipped' || last.status === 'failed')
  let next = 'No next run'

  if (entry.nextRun) {
    next = `Next ${calendarDay({
      at: entry.nextRun,
      timezone: entry.timezone,
    })}`
  }

  if (!schedule?.enabled) {
    next = 'Off'
  }

  const tone = last?.status === 'failed' ? 'text-meta text-red' : 'text-meta text-muted'
  let status = <p className="text-meta text-muted">{next}</p>

  if (entry.issue) {
    status = <p className="text-meta text-red">{entry.issue}</p>
  } else if (outcome) {
    status = (
      <div className={tone}>
        <p>{runLabel({ run: last })}</p>
        {last.taskId && (
          <TaskReference id={last.taskId} openTask={openTask}>Open task</TaskReference>
        )}
      </div>
    )
  }

  return (
    <article className="flex items-start gap-3 border-b border-line py-4 last:border-0" data-schedule-id={entry.id}>
      <span className="pt-2 text-muted"><Icon name={icon} size={ICON_SIZE.toolbar} /></span>
      <div className="min-w-0 flex-1 wrap-anywhere">
        <Button className="max-w-full justify-start px-0 py-0 text-left font-medium" onClick={select}>{schedule?.title ?? 'Unreadable schedule'}</Button>
        {schedule && (
          <p className="text-meta text-muted">{repeatText({
            when: schedule.when,
            timezone: entry.timezone,
          })}
          </p>
        )}
        {status}
      </div>
      <ScheduleMenu
        entry={entry}
        edit={select}
        change={toggle}
        remove={remove}
      />
    </article>
  )
}

export function SchedulesButton({ open }: { open(): void }) {
  return (
    <IconButton
      label={NAME}
      title={`${NAME} ${shortcutLabel({ id: 'schedules' })}`}
      icon="reminder"
      onClick={open}
    />
  )
}

export function Schedules({
  titanId,
  command,
  connected,
  active,
  shown,
  show,
  hide,
  projects,
  titans,
  openTask,
}: {
  titanId: string
  command: Command
  connected: boolean
  active: boolean
  shown: boolean
  show(): void
  hide(): void
  projects?: TitanProject[]
  titans: {
    id: string
    name: string
  }[]
  openTask({ id }: { id: string }): unknown
}) {
  const schedules = useSchedules({
    titanId,
    command,
    connected,
  })
  const [
    selected,
    setSelected,
  ] = useState<string>()
  const [
    creating,
    setCreating,
  ] = useState(false)
  const [
    draftId,
    setDraftId,
  ] = useState(() => crypto.randomUUID())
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
  const search = useListSearch()
  const page = schedules.view
  const rows = page?.schedules ?? []
  const entry = rows.find(row => row.id === selected)
  const timezone = page?.timezone
  const route = `${location.pathname}${location.search}`

  useShortcut({
    id: 'schedules',
    enabled: active,
    run: show,
  })
  useEffect(
    () => {
      if (!active || !connected || !page) {
        return
      }

      const url = new URL(location.href)
      const id = url.searchParams.get('schedule')

      if (!id) {
        return
      }

      show()
      setCreating(false)

      if (page.schedules.some(row => row.id === id)) {
        setSelected(id)
        setMissing('')
      } else {
        setSelected(undefined)
        setMissing('This schedule is no longer available.')
      }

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
      page,
    ],
  )

  const select = ({ id }: { id: string }) => {
    setSelected(id)
    setCreating(false)
    setMissing('')
    setError('')
  }

  const back = () => {
    setSelected(undefined)
    setCreating(false)
    setError('')
  }

  const mutate = async ({
    args,
    id,
    patch,
  }: {
    args: string[]
    id: string
    patch: Parameters<typeof schedules.mutate>[0]['patch']
  }) => {
    try {
      setError('')

      return await schedules.mutate({
        args,
        patch: {
          ...patch,
          id,
        },
      })
    } catch (failure) {
      setError((failure as Error).message)
      throw failure
    }
  }

  const toggle = ({ entry }: { entry: ScheduleView }) => {
    const enabled = !entry.schedule?.enabled
    void mutate({
      id: entry.id,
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

  const save = async ({ schedule }: { schedule: Schedule }) => {
    const saved = mutate({
      id: schedule.id,
      args: [
        '--save',
        JSON.stringify(schedule),
      ],
      patch: {
        id: schedule.id,
        schedule,
      },
    })

    if (creating) {
      setCreating(false)
      setSelected(schedule.id)
    }

    const receipt = await saved
    setDraftId(current => current === schedule.id ? crypto.randomUUID() : current)

    return receipt
  }

  const close = () => {
    setMissing('')
    hide()
  }

  const task = ({ id }: { id: string }) => {
    close()
    openTask({ id })
  }

  const matches = filterRows({
    rows: rows.map(item => prepareRow({
      item: {
        ...item,
        title: item.schedule?.title ?? item.id,
      },
      fallback: item.issue,
    })),
    query: search.query,
  })
  const recent = rows.flatMap(entry => entry.runs.map(run => ({
    run,
    title: entry.schedule?.title,
    timezone: entry.timezone,
  }))).sort((
    left,
    right,
  ) => right.run.recordedAt.localeCompare(left.run.recordedAt))
    .slice(
      0,
      RECENT,
    )
  const draftSelected = selected === draftId
  let editorId: string | undefined

  if (creating || draftSelected) {
    editorId = draftId
  } else if (entry?.schedule && entry.issue !== TITAN_REMOVED) {
    editorId = entry.id
  }

  let selectedTitle = entry?.schedule?.title ?? NAME

  if (creating || draftSelected && !entry) {
    selectedTitle = `New ${SCHEDULE_NAME}`
  }

  const newEntry = () => {
    setCreating(true)
    setSelected(undefined)
    setDraftId(crypto.randomUUID())
    setError('')
  }

  return (
    <>
      {shown && (
        <Dialog title={selectedTitle} close={close} className="h-usage-window-height w-dialog overflow-hidden">
          <PendingStatus intents={schedules.intents} />
          {(error || schedules.error) && <div className="px-4 pt-2"><ErrorBanner role="alert">{error || schedules.error}</ErrorBanner></div>}
          {editorId && timezone ? (
            <ScheduleEditor
              key={`${editorId}:${timezone}`}
              id={editorId}
              titanId={titanId}
              timezone={timezone}
              entry={entry}
              command={command}
              projects={projects}
              save={save}
              back={back}
            >
              {entry?.issue && <ErrorBanner role="alert">{entry.issue}</ErrorBanner>}
              {entry && <RunHistory entry={entry} command={command} openTask={task} />}
            </ScheduleEditor>
          ) : entry ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-4"><Button onClick={back}>All schedules</Button><p className="py-3 text-red">{entry.issue}</p>
              {entry.schedule && (
                <Select
                  label="Move to Titan"
                  value=""
                  options={[
                    {
                      value: '',
                      label: 'Move to Titan',
                    },
                    ...titans.map(titan => ({
                      value: titan.id,
                      label: titan.name,
                    })),
                  ]}
                  onChange={({ value }) => {
                    if (value) {
                      void mutate({
                        id: entry.id,
                        args: [
                          '--move-to',
                          value,
                        ],
                        patch: {
                          id: entry.id,
                          deleted: value !== titanId,
                        },
                      }).then(back)
                        .catch(refusalShown)
                    }
                  }}
                />
              )}
              <Button onClick={() => setDeleting(entry)}>Delete</Button>
            </div>
          ) : (
            <>
              {missing && <p className="px-4 pt-2 text-muted">{missing}</p>}
              <SearchedList
                label={`Search ${NAME.toLowerCase()}`}
                search={search}
                hits={matches.length}
                open={({ index }) => {
                  const row = matches[index]

                  if (row) {
                    select({ id: row.row.item.id })
                  }
                }}
              >
                <div className="min-h-0 flex-1 overflow-y-auto px-4">
                  {!page && <p className="py-4 text-muted">Loading…</p>}
                  {page && !rows.length && <p className="py-4 text-muted">No schedules yet.</p>}
                  {matches.map((
                    match,
                    index,
                  ) => (
                    <div key={match.row.item.id} {...search.row({ index })}><ScheduleRow
                      entry={match.row.item}
                      openTask={task}
                      select={() => select({ id: match.row.item.id })}
                      toggle={() => toggle({ entry: match.row.item })}
                      remove={() => setDeleting(match.row.item)}
                    />
                    </div>
                  ))}
                  {!search.query && !!recent.length && (
                    <section aria-label="Recent runs" className="pt-4"><h3 className="text-meta text-muted">Recent</h3>{recent.map(({
                      run,
                      title,
                      timezone: runZone,
                    }) => (
                      <RunRow
                        key={run.id}
                        run={run}
                        title={title}
                        timezone={runZone}
                        openTask={task}
                      />
                    ))}
                    </section>
                  )}
                </div>
              </SearchedList>
              <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-4 py-3"><span className="text-meta text-muted">Times in {timezone}</span><Button variant="primary" disabled={!page || !connected} onClick={newEntry}><Icon name="plus" size={ICON_SIZE.inline} />New</Button></footer>
            </>
          )}
          {deleting && (
            <ConfirmDialog
              title={`Delete ${deleting.schedule?.title ?? SCHEDULE_NAME}?`}
              confirm="Delete"
              close={() => setDeleting(undefined)}
              onConfirm={() => {
                const id = deleting.id
                void mutate({
                  id,
                  args: ['--delete'],
                  patch: {
                    id,
                    deleted: true,
                  },
                }).then(back)
                  .catch(refusalShown)
              }}
            >Its saved run history stays on disk.
            </ConfirmDialog>
          )}
        </Dialog>
      )}
    </>
  )
}
