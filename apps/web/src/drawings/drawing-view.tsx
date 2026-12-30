import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import type { SavedNote } from '#chat/note-reference.ts'
import { FollowingNotes } from './following-notes.tsx'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import type { Drawing } from '#drawings/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ContextMenu } from '#web-shared/ui/menu.tsx'
import { relativeTime } from '#web-tasks/brief.ts'
import { focusElement } from '#web-shared/ui/focus.ts'
import { useCovered } from '#web-shared/covered.tsx'
import { matchesShortcut } from '#web-shared/shortcuts.ts'
import { focusChatComposer } from '#web-chat/composer-shortcut.ts'
import { openDrafts, type ChatDrafts } from '#web-chat/chat-drafts.ts'
import { DrawingBar, madeFor, shownScheme, StartOverButton, type Base } from './drawing-bar.tsx'
import { drawingMark, markChoice, markPlace, numberedPlaces } from './drawing-notes.tsx'
import { useDrawingWarnings } from './drawing-warnings.tsx'
import { DrawingPage, type Choice, type Mark, type Place, type ShownPlace } from './drawing-page.tsx'

const NO_DRAFTS = () => () => {}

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
    toggleOpen,
    closeOpen,
  ] = useDisclosure({ initial: false })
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
        onClick={toggleOpen}
      >
        {versionLabel({ version: shown })} · {age({ version: shown })}
        <Icon name="chevron_down" size={ICON_SIZE.inline} />
      </Button>
      {open && (
        <ContextMenu
          label="Versions"
          anchor={control}
          opener={control}
          close={closeOpen}
        >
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

// KEEP: The card's chat beside the drawing makes its drafts, so they are there only once both are on the page.
function useMarks({
  titanId,
  task,
  drawing,
}: {
  titanId: string
  task: string
  drawing: string
}) {
  const [
    drafts,
    setDrafts,
  ] = useState<ChatDrafts>()
  useLayoutEffect(
    () => setDrafts(openDrafts({
      titanId,
      chat: task,
    })),
    [
      titanId,
      task,
    ],
  )
  const comments = useSyncExternalStore(
    drafts?.subscribe ?? NO_DRAFTS,
    () => drafts?.read().comments,
  )
  const places = numberedPlaces({ comments: comments ?? [] })
    .filter(({ comment }) => comment.drawing?.name === drawing)
  const marksOn = ({ version }: { version: number }): Mark[] => places
    .filter(({ comment }) => comment.drawing?.version === version)
    .map(drawingMark)

  return {
    drafts,
    comments: comments ?? [],
    marksOn,
  }
}

export function DrawingView({
  titanId,
  task,
  drawing,
  version,
  place,
  address,
  phone,
  showVersion,
  showChat,
  seen,
  readFollowing,
  showNote,
  lost,
  close,
}: {
  titanId: string
  task: string
  drawing: Drawing
  version?: number
  place?: ShownPlace
  address({ version }: { version: number }): string | undefined
  phone: boolean
  showVersion({ version }: { version?: number }): void
  showChat(): void
  seen({ version }: { version: number }): void
  readFollowing({ version }: { version: number }): Promise<SavedNote[]>
  showNote({ note }: { note: SavedNote }): void
  lost(): void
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
  const [
    chosen,
    setChosen,
  ] = useState<Base>(() => ({
    mode: 'play',
    width: phone ? 'phone' : 'computer',
    scheme: shownScheme(),
  }))
  const change = ({ base: next }: { base: Partial<Base> }) => setChosen(current => ({
    ...current,
    ...next,
  }))
  const [
    starts,
    setStarts,
  ] = useState(0)
  const commenting = chosen.mode === 'comment'
  const toggleComment = () => change({ base: { mode: commenting ? 'play' : 'comment' } })
  const covered = useCovered()

  const focusComposer = () => {
    flushSync(showChat)
    focusChatComposer({ from: document.querySelector(`[data-floating-card="${CSS.escape(task)}"] .chat-frame`) })
  }

  const press = useEffectEvent(({ event }: { event: KeyboardEvent }) => {
    if (covered) {
      return
    }

    const togglesComment = matchesShortcut({
      id: 'drawing-comment',
      event,
    })

    if (togglesComment) {
      event.preventDefault()

      if (!event.repeat) {
        toggleComment()
      }
    }

    const focusesComposer = !event.isComposing && matchesShortcut({
      id: 'focus-composer',
      event,
    })

    if (focusesComposer) {
      event.preventDefault()
      focusComposer()
    }
  })
  useEffect(
    () => {
      const controller = new AbortController()
      window.addEventListener(
        'keydown',
        event => press({ event }),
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
  const {
    drafts,
    comments,
    marksOn,
  } = useMarks({
    titanId,
    task,
    drawing: drawing.name,
  })
  const [
    held,
    setHeld,
  ] = useState(newest.number)
  const waits = version === undefined && held !== newest.number
    && marksOn({ version: held }).length > 0
  const shownNumber = version ?? (waits ? held : newest.number)
  useEffect(
    () => setHeld(shownNumber),
    [shownNumber],
  )
  const shown = drawing.versions.find(({ number }) => number === shownNumber) ?? newest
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

  const base = madeFor({
    base: chosen,
    version: shown,
  })
  const narrow = base.width === 'phone' && !phone
  const wide = base.width === 'computer' && phone

  const shownDrawing = {
    name: drawing.name,
    title: drawing.title,
    version: shown.number,
  }

  const warnings = useDrawingWarnings({
    address: nextPage,
    version: shown,
    base,
    phone,
    drafts,
    comments,
    drawing: shownDrawing,
    change,
  })
  const warningPressedLast = (warnings.place?.pressedAt ?? 0) > (place?.pressedAt ?? 0)
  const lastPressed = warningPressedLast ? warnings.place : place

  const comment = ({ place }: { place: Place }) => {
    if (!drafts) {
      return
    }

    const id = markPlace({
      drafts,
      drawing: shownDrawing,
      place,
    })
    showChat()
    requestAnimationFrame(() => focusElement({ selector: `[data-floating-card="${CSS.escape(task)}"] [data-comment-ref="${id}"] .composer-text` }))
  }

  const choose = ({ choice }: { choice: Choice }) => {
    if (!drafts || !choice.key) {
      return
    }

    markChoice({
      drafts,
      drawing: shownDrawing,
      choice,
    })

    if (choice.text) {
      showChat()
    }
  }

  const showNewest = () => {
    setHeld(newest.number)
    showVersion({})
  }

  const letGoOfCommentPlace = () => showVersion({ version })

  const startOver = () => {
    letGoOfCommentPlace()
    warnings.forgetPlace()
    setStarts(count => count + 1)
  }

  const bar = <DrawingBar base={base} version={shown} change={change} />

  return (
    <section aria-label={`Drawing ${drawing.title}`} className="flex min-w-0 flex-1 flex-col bg-surface">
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
        {!phone && bar}
        {warnings.control}
        <StartOverButton startOver={startOver} />
        <IconButton
          icon="close"
          label="Close drawing"
          aria-keyshortcuts="Escape"
          onClick={close}
        />
      </header>
      <FollowingNotes version={shown.number} read={readFollowing} show={showNote} />
      {shown !== newest && (
        <p className="m-0 flex items-center gap-2 border-b border-line bg-gold-wash px-4 py-1.5" role="status">
          {waits ? `Version ${newest.number} is here.` : `You are looking at version ${shown.number}.`}
          <Button className="min-h-0 border-0 px-1 py-0 font-bold text-gold" onClick={showNewest}>Show version {newest.number}</Button>
        </p>
      )}
      <div className={`relative isolate flex min-h-0 flex-1 ${narrow ? 'justify-center bg-raised' : ''} ${wide ? 'overflow-x-auto' : ''}`}>
        {page.current && (
          <DrawingPage
            key={starts}
            title={drawing.title}
            address={page.current}
            base={{
              scheme: base.scheme,
              commenting,
              marks: marksOn({ version: shown.number }),
            }}
            className={`h-full ${narrow ? 'w-drawing-phone border-x border-line' : ''} ${wide ? 'w-drawing-computer flex-none' : ''} ${narrow || wide ? '' : 'w-full'}`}
            coversBottom={phone}
            shownPlace={nextPage ? lastPressed : undefined}
            onPageOpened={warnings.pageOpened}
            onPlace={comment}
            onChoice={choose}
            onLost={lost}
            onEscape={close}
            onToggle={toggleComment}
            onComposer={focusComposer}
          />
        )}
        {warnings.check}
      </div>
      {phone && (
        <footer className="flex items-center gap-2 border-t border-line px-3 pt-2 pb-screen-card-bottom [&_.segmented>button]:min-h-10 [&_.segmented>button]:px-3">
          {bar}
          <Button className="ml-auto min-h-11 px-3" aria-label="Chat" onClick={showChat}><Icon name="comments" size={ICON_SIZE.control} /></Button>
        </footer>
      )}
    </section>
  )
}
