import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { nightSubjectKey } from '#hypnos/subject-key.ts'
import { useEffect, useId, useRef, useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { Button, Input } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { Tabs, panelId, tabId } from '#web-shared/ui/tabs.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { PendingStatus } from '#web-shared/ui/pending-status.tsx'
import { useComposerSources } from '#web-chat/composer-sources.tsx'
import { openWorkspaceTarget } from '#web-app/workspace-target.ts'
import { closeHypnos } from './open.ts'
import { acknowledgeMorning, type useHypnos } from './resource.ts'
import { useMorning, morningOpen, type MorningDecision, type MorningTask } from './morning-data.ts'
import { MorningDecisionItem, MorningTaskItem } from './morning-items.tsx'
import { TITAN_CARD } from '#titan/identity.ts'
import { nightCommentText, quoteNightItem } from './comment.ts'

function RecordedJson({ value }: { value: unknown }) {
  return (
    <RichText
      text={`~~~json\n${JSON.stringify(
        value,
        null,
        2,
      )}\n~~~`}
    />
  )
}

export function Morning({
  titanId,
  nightId,
  workspace,
  command,
  connected,
  resource,
  navigate,
}: {
  titanId: string
  nightId: string
  workspace: string
  command: Command
  connected: boolean
  resource: ReturnType<typeof useHypnos>['resource']
  navigate({ url }: { url: string }): Promise<void>
}) {
  const morning = useMorning({
    nightId,
    command,
    connected,
    workspace,
  })
  const { notify } = useComposerSources()
  const prefix = useId()
  const [
    selected,
    select,
  ] = useState('done')
  const [
    search,
    setSearch,
  ] = useState('')
  const [
    log,
    setLog,
  ] = useState(false)
  const acknowledgement = useRef({
    id: crypto.randomUUID(),
    sent: false,
  })
  const value = morning.value
  const native = resource.snapshot().confirmed
  const lastNight = native?.available ? native.lastNight : null
  const ended = lastNight?.id === nightId ? lastNight.endedAt : undefined
  const refreshedEnd = useRef('')
  useEffect(
    () => {
      if (ended && !value?.details.endedAt && refreshedEnd.current !== ended) {
        refreshedEnd.current = ended
        morning.reload()
      }
    },
    [
      ended,
      value?.details.endedAt,
    ],
  )
  const error = morning.error || resource.snapshot().error

  const acknowledge = async () => {
    acknowledgement.current.sent = true
    await acknowledgeMorning({
      resource,
      command,
      nightId,
      id: acknowledgement.current.id,
    })
    morning.reload()
  }

  const tryAcknowledgement = () => void acknowledge().catch(() => undefined)

  useEffect(
    () => {
      if (value?.details.endedAt && connected && !value.openedAt && !acknowledgement.current.sent) {
        tryAcknowledgement()
      }
    },
    [
      value,
      connected,
    ],
  )

  const subjectRow = ({
    taskId,
    titanId: historicalTitan,
  }: {
    taskId: string
    titanId: string
  }) =>
    value?.tasks.find(row => nightSubjectKey(row) === nightSubjectKey({
      taskId,
      titanId: historicalTitan,
    }))

  const reveal = async ({
    taskId,
    titanId: historicalTitan,
  }: {
    taskId: string
    titanId: string
  }) => {
    const row = subjectRow({
      taskId,
      titanId: historicalTitan,
    })
    const owner = row?.ownerTitanId ?? historicalTitan
    const target = taskId === TITAN_CARD ? {
      titan: owner,
      chat: true,
    } : {
      titan: owner,
      id: taskId,
      chat: true,
    }
    closeHypnos()

    try {
      return await openWorkspaceTarget({
        navigate,
        target,
      })
    } catch (error) {
      notify({ text: (error as Error).message })

      return false
    }
  }

  const comment = async ({
    row,
    decision,
  }: {
    row?: MorningTask
    decision?: MorningDecision
  } = {}) => {
    const task = decision?.taskId ?? row?.taskId ?? TITAN_CARD
    const historical = decision ?? row
    const matching = historical ? subjectRow(historical) : undefined
    const owner = row?.ownerTitanId ?? matching?.ownerTitanId ?? titanId
    const nightTitle = `Night starting ${value?.range.from ?? nightId}`
    const fallback = row ? row.title : nightTitle
    const text = decision?.summary ?? row?.summary ?? fallback

    if (!await reveal({
      taskId: task,
      titanId: owner,
    })) {
      return
    }

    quoteNightItem({
      titanId: owner,
      task,
      text: nightCommentText({
        nightId,
        item: decision?.id ?? row?.result?.id ?? row?.taskId,
        text,
      }),
    })
  }

  const query = search.trim().toLocaleLowerCase()
  const matches = ({ text }: { text: string }) => !query || text.toLocaleLowerCase().includes(query)
  const open = value ? morningOpen({ morning: value }) : []
  let tasks: MorningTask[] = []

  if (value) {
    if (selected === 'done') {
      tasks = value.done
    }

    if (selected === 'needs-you') {
      tasks = value.needsYou
    }

    if (selected === 'open') {
      tasks = open
    }
  }

  const shownTasks = tasks.filter(row => matches({ text: `${row.title} ${row.summary ?? ''}` }))
  const decisions = value?.decisions.filter(row => matches({ text: `${row.link} ${row.summary} ${row.why ?? ''} ${row.effect ?? ''}` })) ?? []
  const tabs = [
    {
      id: 'done',
      label: `Done ${value?.done.length ?? 0}`,
    },
    {
      id: 'decisions',
      label: `Decisions ${value?.decisions.length ?? 0}`,
    },
    {
      id: 'needs-you',
      label: `Needs you ${value?.needsYou.length ?? 0}`,
    },
    {
      id: 'open',
      label: `Open ${open.length}`,
    },
  ]
  const empty = selected === 'decisions' ? decisions.length === 0 : shownTasks.length === 0
  const format = new Intl.DateTimeFormat(
    [],
    {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: value?.details.timeZone,
    },
  )
  const period = value ? `${format.format(new Date(value.range.from))} → ${format.format(new Date(value.range.to))} · ${value.details.timeZone}` : ''
  const actions = (
    <><IconButton
      icon="reset"
      label="Refresh"
      disabled={!value || !connected || morning.reloading}
      onClick={morning.reload}
    /><Button disabled={!value} onClick={() => setLog(!log)}>{log ? 'Catch-up' : 'Full log'}</Button>
    </>
  )

  return (
    <Dialog
      title="Morning catch-up"
      actions={actions}
      className="h-dialog-height w-dialog-wide"
      close={closeHypnos}
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-col gap-3 border-b border-line px-5 py-4 max-phone:px-4">
          <div><h2 className="text-pane font-medium">{workspace}</h2><p className="mt-1 text-meta wrap-anywhere text-muted">{period}</p></div>
          {!log && (
            <><Input
              aria-label="Search catch-up"
              placeholder="Search"
              value={search}
              onChange={event => setSearch(event.target.value)}
            /><Tabs
              compact
              prefix={prefix}
              label="Night catch-up"
              tabs={tabs}
              selected={selected}
              select={({ id }) => select(id)}
            />
            </>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 max-phone:px-4">
          {error && <ErrorBanner role="alert">{error}</ErrorBanner>}
          {!value && !morning.error && <p className="py-4 text-ui text-muted">Reading the saved night…</p>}
          {value && !value.details.endedAt && <p className="py-3 text-ui text-muted">Waking…</p>}
          {value?.warnings.map(warning => <p key={warning} className="py-2 text-ui text-muted">{warning}</p>)}
          {value?.coverage?.gaps.length ? <p className="py-3 text-ui text-muted">An interval has no observations.</p> : null}
          {value && log && (
            <div className="flex min-w-0 flex-col gap-4 py-4 wrap-anywhere">{[
              ...value.history,
              ...value.records,
            ].sort((
              a,
              b,
            ) => a.at.localeCompare(b.at)).map(event => <section key={event.id}><h3 className="mb-1 text-meta text-muted">{event.at}</h3><RecordedJson value={event} /></section>)}
            </div>
          )}
          {value && log && value.tasks.map(row => (
            <section className="border-b border-line py-4 wrap-anywhere" key={`${row.titanId}:${row.taskId}`}>
              <RichText
                text={row.link}
                openTask={({ id }) => reveal({
                  taskId: id,
                  titanId: row.titanId,
                })}
              />
              <RecordedJson
                value={{
                  spans: row.spans,
                  activity: row.activity,
                  outcome: row.outcome,
                  links: row.links,
                  attention: row.attention,
                }}
              />
            </section>
          ))}
          {!log && (
            <div
              role="tabpanel"
              id={panelId({
                prefix,
                id: selected,
              })}
              aria-labelledby={tabId({
                prefix,
                id: selected,
              })}
            >
              {selected === 'decisions' ? decisions.map(decision => (
                <MorningDecisionItem
                  key={decision.id}
                  decision={decision}
                  timeZone={value?.details.timeZone}
                  openTask={({ id }) => reveal({
                    taskId: id,
                    titanId: decision.titanId,
                  })}
                  commentAvailable={!!subjectRow(decision)?.ownerTitanId}
                  comment={() => comment({ decision })}
                />
              )) : shownTasks.map(row => (
                <MorningTaskItem
                  key={`${row.titanId}:${row.taskId}`}
                  row={row}
                  openTask={({ id }) => reveal({
                    taskId: id,
                    titanId: row.titanId,
                  })}
                  comment={() => comment({ row })}
                />
              ))}
              {value && empty && <p className="py-5 text-ui text-muted">{query ? 'No matching items.' : 'Nothing recorded here.'}</p>}
            </div>
          )}
        </div>
        <div className="flex shrink-0 justify-end border-t border-line px-5 py-3"><Button disabled={!value} onClick={() => comment()}>Comment on night</Button></div>
      </div>
      <PendingStatus intents={resource.snapshot().intents} />
      {resource.snapshot().error && (
        <Button disabled={!connected} onClick={tryAcknowledgement}>Try again</Button>
      )}
    </Dialog>
  )
}
