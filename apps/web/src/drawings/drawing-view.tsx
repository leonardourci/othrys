import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { Drawing } from '#drawings/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ContextMenu } from '#web-shared/ui/menu.tsx'
import { relativeTime } from '#web-tasks/brief.ts'
import { plainEscape } from '#web-tasks/floating-cards.tsx'
import { DrawingPage } from './drawing-page.tsx'

type Version = Drawing['versions'][number]

const versionLabel = ({ version }: { version: Version }) => `Version ${version.number}`

function VersionPicker({
  versions,
  shown,
  now,
  pick,
}: {
  versions: Version[]
  shown: Version
  now: number
  pick({ version }: { version: Version }): void
}) {
  const control = useRef<HTMLButtonElement>(null)
  const [
    open,
    setOpen,
  ] = useState(false)
  const age = ({ version }: { version: Version }) => relativeTime({
    at: version.at,
    now,
  })

  return (
    <>
      <Button
        ref={control}
        className="min-h-0 shrink-0 border-0 px-1.5 py-1 text-muted max-phone:-ml-1.5"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        {versionLabel({ version: shown })} · {age({ version: shown })}
        <Icon name="chevron_down" size={ICON_SIZE.inline} />
      </Button>
      {open && (
        <ContextMenu label="Versions" anchor={control} close={() => setOpen(false)}>
          {versions.toReversed().map(version => (
            <Button
              key={version.number}
              role="menuitem"
              aria-current={version === shown || undefined}
              onClick={() => pick({ version })}
            >
              {versionLabel({ version })}
              <span className="ml-auto pl-4 text-meta text-muted">{age({ version })}</span>
            </Button>
          ))}
        </ContextMenu>
      )}
    </>
  )
}

export function DrawingView({
  drawing,
  version,
  address,
  phone,
  showVersion,
  showChat,
  seen,
  close,
}: {
  drawing: Drawing
  version?: number
  address({ version }: { version: number }): string | undefined
  phone: boolean
  showVersion({ version }: { version?: number }): void
  showChat(): void
  seen({ version }: { version: number }): void
  close(): void
}) {
  const [
    now,
    setNow,
  ] = useState(Date.now)
  useEffect(
    () => {
      const timer = setInterval(
        () => setNow(Date.now()),
        30_000,
      )

      return () => clearInterval(timer)
    },
    [],
  )
  const escape = useEffectEvent(({ event }: { event: KeyboardEvent }) => {
    if (plainEscape({ event })) {
      event.preventDefault()
      close()
    }
  })
  useEffect(
    () => {
      const controller = new AbortController()
      window.addEventListener(
        'keydown',
        event => escape({ event }),
        {
          capture: true,
          signal: controller.signal,
        },
      )

      return () => controller.abort()
    },
    [],
  )
  const newest = drawing.versions.at(-1)!
  const shown = drawing.versions.find(({ number }) => number === version) ?? newest
  const unseen = shown.number > (drawing.seen ?? 0)
  useEffect(
    () => {
      if (unseen) {
        seen({ version: shown.number })
      }
    },
    [
      unseen,
      shown.number,
    ],
  )
  const nextPage = address({ version: shown.number })
  // The page before stays until the next one has its address, so the frame keeps its place and never blinks.
  const page = useRef(nextPage)

  if (nextPage) {
    page.current = nextPage
  }

  return (
    <section aria-label={`Drawing ${drawing.title}`} className="flex min-w-0 flex-1 flex-col bg-surface max-phone:pt-window-top">
      <header className="flex min-h-12 items-center gap-2 border-b border-line py-1.5 pr-2 pl-4 max-phone:pl-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 max-phone:flex-col max-phone:items-start max-phone:gap-0">
          <h2 className="m-0 max-w-full truncate text-ui font-bold">{drawing.title}</h2>
          <VersionPicker
            versions={drawing.versions}
            shown={shown}
            now={now}
            pick={({ version: picked }) => showVersion({
              version: picked === newest ? undefined : picked.number,
            })}
          />
        </div>
        <IconButton
          icon="close"
          label="Close drawing"
          aria-keyshortcuts="Escape"
          onClick={close}
        />
      </header>
      {shown !== newest && (
        <p className="m-0 flex items-center gap-2 border-b border-line bg-gold-wash px-4 py-1.5" role="status">
          You are looking at version {shown.number}.
          <Button className="min-h-0 border-0 px-1 py-0 font-bold text-gold" onClick={() => showVersion({})}>Show version {newest.number}</Button>
        </p>
      )}
      {page.current ? <DrawingPage title={drawing.title} address={page.current} className="min-h-0 w-full flex-1" /> : <div className="flex-1" />}
      {phone && (
        <footer className="flex justify-end border-t border-line px-3 pt-2 pb-screen-card-bottom">
          <Button className="min-h-11" onClick={showChat}><Icon name="comments" size={ICON_SIZE.control} />Chat</Button>
        </footer>
      )}
    </section>
  )
}
