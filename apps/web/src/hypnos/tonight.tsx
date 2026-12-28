import { useEffect, useRef, useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { ComposerField } from '#web-chat/composer-field.tsx'
import { useMemoryText } from '#web-memory/use-memory-text.ts'
import { Button, ReadOnlyFields } from '#web-shared/ui/controls.tsx'
import { PendingStatus } from '#web-shared/ui/pending-status.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { Disclosure } from '#web-shared/ui/disclosure.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { closeHypnos, showTonight, useHypnosOpen } from './open.ts'
import { changeNight, refreshNight, type HypnosPage, type useHypnos } from './resource.ts'
import { nightClock } from './time.ts'
import { Protection, WakeFields } from './tonight-fields.tsx'

type NightResource = ReturnType<typeof useHypnos>['resource']

export function Tonight({
  page,
  command,
  connected,
  resource,
  notify,
}: {
  page: HypnosPage
  command: Command
  connected: boolean
  resource: NightResource
  notify({ text }: { text: string }): void
}) {
  const snapshot = resource.snapshot()
  const request = useHypnosOpen()?.request
  const actions = {
    command,
    resource,
  }
  const unknown = snapshot.intents.some(intent => intent.stage === 'unknown')
  const [
    note,
    setNote,
  ] = useState(page.night?.note ?? '')
  const [
    wake,
    setWake,
  ] = useState({
    date: page.wakeDate,
    time: page.wakeTime,
  })
  const rules = useMemoryText({
    file: page.rulesMemoryFile,
    entry: { revision: page.rulesRevision },
    command,
    connected: connected && !unknown,
    notify,
  })
  const lastRead = useRef(rules.saved)
  const noteFocused = useRef(false)
  useEffect(
    () => {
      if (!noteFocused.current) {
        setNote(page.night?.note ?? '')
      }
    },
    [page.night?.note],
  )
  useEffect(
    () => {
      if (rules.saved === undefined || rules.saved === lastRead.current) {
        return
      }

      lastRead.current = rules.saved
      void refreshNight(actions)
    },
    [
      rules.saved,
      resource,
      command,
    ],
  )

  const commitNote = () => {
    noteFocused.current = false

    if (unknown || !page.night || note === page.night.note) {
      return
    }

    void changeNight({
      ...actions,
      args: [
        '--note',
        note,
      ],
      patch: {
        action: 'note',
        note,
      },
    }).catch(() => undefined)
  }

  const active = !!page.night
  const ruleText = rules.text ?? page.rules
  const saved = ruleText === rules.saved
  const changesRules = active && page.night!.rules !== page.rules
  const canStart = connected && saved && !!ruleText.trim() && !!wake.date && !!wake.time
  const start = () => changeNight({
    ...actions,
    args: [
      '--start',
      '--wake-local',
      `${wake.date}T${wake.time}`,
      '--wake-zone',
      page.timeZone,
      '--note',
      note,
    ],
    patch: { action: 'start' },
  })

  const startOrEnd = () => {
    const running = active ? changeNight({
      ...actions,
      args: ['--end'],
      patch: { action: 'end' },
    }) : start()
    closeHypnos({ request })
    void running.catch(() => showTonight({ request }))
  }

  const until = page.night ? nightClock({
    at: page.night.wakeAt,
    timeZone: page.timeZone,
  }) : ''
  const title = active ? 'Hypnos active' : 'Tonight'
  const error = rules.error || snapshot.error

  return (
    <Dialog title="Tonight" className="h-dialog-height w-dialog" close={closeHypnos}>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4 max-phone:px-4">
        <div className="flex items-center gap-3">
          <span className="rounded-lg bg-gold-wash p-3 text-gold"><Icon name="hypnos" size={ICON_SIZE.brand} /></span>
          <div className="min-w-0 flex-1"><p className="text-pane font-medium">{title}</p><p className="text-ui text-muted">{page.polis}</p></div>
          {active && <span className="text-ui text-gold tabular-nums">Until {until}</span>}
        </div>
        <WakeFields
          page={page}
          actions={actions}
          disabled={!connected || unknown}
          wake={wake}
          update={setWake}
        />
        <ReadOnlyFields.Provider value={!connected || unknown}>
          <section className="flex flex-col gap-2" aria-label="Remembered night rules">
            <div className="flex items-center justify-between gap-2"><h2 className="text-ui font-medium">Remembered</h2>{changesRules && (
              <Button
                disabled={!connected || unknown || !saved}
                onClick={() => void changeNight({
                  ...actions,
                  args: ['--apply-rules'],
                  patch: {
                    action: 'rules',
                    rules: page.rules,
                  },
                }).catch(() => undefined)}
              >Use tonight
              </Button>
            )}
            </div>
            <ComposerField label="Night rules" value={ruleText} change={rules.edit} />
            {rules.changedUnderEdits && <div className="flex flex-wrap items-center gap-2 text-ui"><span>The rules changed elsewhere.</span><Button disabled={rules.saving} onClick={rules.takeFile}>Use file</Button><Button disabled={rules.saving} onClick={() => void rules.keepMine()}>Keep mine</Button></div>}
          </section>
          <section className="flex flex-col gap-2" aria-label="Tonight only">
            <h2 className="text-ui font-medium">Tonight only</h2>
            <ComposerField
              label="Tonight only"
              placeholder="For this night"
              value={note}
              change={({ text }) => {
                noteFocused.current = true
                setNote(text)
              }}
              onBlur={commitNote}
            />
          </section>
        </ReadOnlyFields.Provider>
        {active && <Protection page={page} command={command} connected={connected} />}
        {page.gaps.length > 0 && <p className="text-ui text-muted">An interval has no observations.</p>}
        {error && <ErrorBanner role="alert">{error}</ErrorBanner>}
        {unknown && (
          <Button
            onClick={() => void changeNight({
              ...actions,
              args: [],
              patch: { action: 'start' },
              retry: true,
            }).catch(() => undefined)}
          >Check again
          </Button>
        )}
        {page.night?.rules !== page.rules && active && <Disclosure title="Rules in use"><RichText text={page.night!.rules} /></Disclosure>}
      </div>
      <div className="flex shrink-0 items-center justify-end border-t border-line px-5 py-3">
        <Button variant="primary" disabled={active ? !connected || unknown : !canStart || unknown} onClick={startOrEnd}>{active ? 'Good morning' : 'Start Hypnos'}</Button>
      </div>

      <PendingStatus intents={snapshot.intents} />
    </Dialog>
  )
}
