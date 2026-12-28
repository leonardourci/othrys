import { useNightClock } from './clock.ts'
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
import { closeHypnos, showTonight, showMorning, useHypnosOpen } from './open.ts'
import { changeNight, refreshNight, type HypnosPage, type useHypnos } from './resource.ts'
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
  ] = useState(page.wakeTime)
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
      if (!connected || rules.saved === undefined || rules.saved === lastRead.current) {
        return
      }

      lastRead.current = rules.saved

      if (rules.saved !== page.rules) {
        void refreshNight(actions)
      }
    },
    [
      rules.saved,
      page.rules,
      connected,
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

  const clockPage = useNightClock({ page })
  const active = !!page.night
  const ruleText = rules.text ?? page.rules
  const saved = ruleText === rules.saved
  const changesRules = !!page.night && page.night.rules !== page.rules
  const canStart = connected && saved && !!ruleText.trim() && !!wake
  const start = () => changeNight({
    ...actions,
    args: [
      '--start',
      '--wake-time',
      wake,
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

    if (active && page.night) {
      showMorning({
        request,
        nightId: page.night.id,
      })
    } else {
      closeHypnos({ request })
    }

    void running.catch(() => showTonight({ request }))
  }

  const title = active ? 'Hypnos active' : page.polis
  const error = rules.error || snapshot.error

  return (
    <Dialog title="Tonight" className="h-dialog-height w-dialog" close={closeHypnos}>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4 max-phone:px-4">
        <div className="flex items-center gap-3">
          <span className="rounded-lg bg-gold-wash p-3 text-gold"><Icon name="hypnos" size={ICON_SIZE.brand} /></span>
          <div className="min-w-0 flex-1"><p className="text-pane font-medium">{title}</p>{active && <p className="text-ui text-muted">{page.polis}</p>}</div>
        </div>
        <WakeFields
          page={clockPage}
          actions={actions}
          disabled={!connected || unknown}
          time={wake}
          update={({ time }) => setWake(time)}
        />
        <ReadOnlyFields.Provider value={!connected || unknown}>
          <section className="flex flex-col gap-2" aria-label="Every night">
            <div className="flex items-center justify-between gap-2"><h2 className="text-ui font-medium">Every night</h2>{changesRules && (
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
            <ComposerField
              label="Night rules"
              value={ruleText}
              placeholder="What agents may decide alone, and what waits for you"
              change={rules.edit}
            />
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
            disabled={!connected}
            onClick={() => void refreshNight(actions)}
          >Check again
          </Button>
        )}
        {page.night && changesRules && <Disclosure title="Rules in use"><RichText text={page.night.rules} /></Disclosure>}
      </div>
      <div className="flex shrink-0 items-center justify-end border-t border-line px-5 py-3">
        <Button variant="primary" disabled={active ? !connected || unknown : !canStart || unknown} onClick={startOrEnd}>{active ? 'Good morning' : 'Good night'}</Button>
      </div>

      <PendingStatus intents={snapshot.intents} />
    </Dialog>
  )
}
