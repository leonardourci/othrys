import { useEffect, useRef } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { PendingStatus } from '#web-shared/ui/pending-status.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { closeHypnos, showTonight, useHypnosOpen, hypnosIsOpen } from './open.ts'
import { changeNight, refreshNight, useHypnos } from './resource.ts'
import { Tonight } from './tonight.tsx'
import { Morning } from './morning.tsx'

export function HypnosWindow({
  titanId,
  titanName,
  command,
  connected,
  notify,
  navigate,
}: {
  titanId: string
  titanName: string
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
  navigate({ url }: { url: string }): Promise<void>
}) {
  const opened = useHypnosOpen()
  const {
    resource,
    view,
    supported,
  } = useHypnos({ titanId })
  const handled = useRef('')
  const own = !!opened?.open && opened.titanId === titanId
  useEffect(
    () => {
      if (!own || !opened?.activate || handled.current === opened.request || !supported) {
        return
      }

      handled.current = opened.request

      const activate = async () => {
        await refreshNight({
          resource,
          command,
        })

        if (!hypnosIsOpen({ request: opened.request })) {
          return
        }

        const snapshot = resource.snapshot()

        if (snapshot.error) {
          showTonight({ request: opened.request })

          return
        }

        const page = snapshot.confirmed
        const startable = page?.available && !page.night && page.rules.trim()
        const wakeTime = startable ? page.suggestedWakeTime : null

        if (!page?.available || !wakeTime) {
          showTonight({ request: opened.request })

          return
        }

        await changeNight({
          resource,
          command,
          args: [
            '--start',
            '--wake-time',
            wakeTime,
            '--wake-zone',
            page.timeZone,
          ],
          patch: { action: 'start' },
        })
        closeHypnos({ request: opened.request })
      }

      void activate().catch(() => showTonight({ request: opened.request }))
    },
    [
      own,
      opened,
      supported,
      resource,
      command,
    ],
  )

  if (own && opened?.scene === 'morning' && opened.nightId) {
    const viewingWorkspace = view?.available ? view.polis : ''

    return (
      <Morning
        key={opened.request}
        titanId={titanId}
        nightId={opened.nightId}
        viewingWorkspace={viewingWorkspace}
        titanName={titanName}
        command={command}
        connected={connected}
        resource={resource}
        navigate={navigate}
      />
    )
  }

  if (!own || !view || opened?.activate) {
    const selected = opened?.titanId === titanId

    return selected ? <PendingStatus intents={resource.snapshot().intents} /> : null
  }

  if (!view.available) {
    return <Dialog title="Tonight" className="h-dialog-height w-dialog" close={closeHypnos}><div className="p-5"><ErrorBanner role="alert">{view.error}</ErrorBanner></div></Dialog>
  }

  return (
    <Tonight
      page={view}
      command={command}
      connected={connected}
      resource={resource}
      notify={notify}
    />
  )
}
