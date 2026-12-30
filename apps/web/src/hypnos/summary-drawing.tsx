import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { MadeFor } from '#drawings/model.ts'
import type { HypnosDrawing } from '#hypnos/page.ts'
import type { Card } from '#tasks/model.ts'
import { useDraftSnapshot, type ChatDrafts } from '#web-chat/chat-drafts.ts'
import { chatAround } from '#web-chat/composer-shortcut.ts'
import { DrawingBar, madeFor, shownScheme, StartOverButton, type Base } from '#web-drawings/drawing-bar.tsx'
import { useDrawingWarnings } from '#web-drawings/drawing-warnings.tsx'
import { DrawingPage, type Choice, type Place } from '#web-drawings/drawing-page.tsx'
import { drawingMark, drawingReply, markChoice, markPlace, numberedPlaces } from '#web-drawings/drawing-notes.tsx'
import { useDrawingPages } from '#web-drawings/use-addresses.ts'
import { phoneLayout } from '#web-shared/card-sizing.ts'
import { matchesShortcut } from '#web-shared/shortcuts.ts'
import { useWorkspaceViewport } from '#web-app/workspace-viewport.tsx'
import { focusElement } from '#web-shared/ui/focus.ts'
import { TaskReference } from '#web-tasks/task-reference.tsx'
import { summaryReference } from './summary-reference.ts'
import { useHypnosView } from './view.tsx'

interface PinnedDrawing {
  pin: HypnosDrawing
  period: string
  revision: number
  drafts: ChatDrafts
  lost(): void
}

export interface DrawingOwner {
  card: Card
  titanId: string
  connected: boolean
}

function DrawingFrame({
  pin,
  period,
  revision,
  drafts,
  lost,
  card,
  titanId,
  connected,
  version,
  picked,
  change,
}: PinnedDrawing & DrawingOwner & {
  version: MadeFor
  picked: Partial<Base>
  change({ base }: { base: Partial<Base> }): void
}) {
  const view = useHypnosView()
  const pages = useDrawingPages({
    card,
    titanId,
    connected,
    wanted: true,
    command: view.commandFor({ id: titanId }),
  })
  const loadedAddress = pages.address({
    name: pin.name,
    version: pin.number,
  })
  const shownAddress = useRef(loadedAddress)

  if (loadedAddress) {
    shownAddress.current = loadedAddress
  }

  const address = shownAddress.current
  const phone = phoneLayout({ width: useWorkspaceViewport().width })
  const base = madeFor({
    base: {
      mode: 'play',
      width: phone ? 'phone' : 'computer',
      scheme: shownScheme(),
      ...picked,
    },
    version,
  })
  const { comments } = useDraftSnapshot({ drafts })
  const drawing = {
    name: pin.name,
    title: pin.title,
    version: pin.number,
    pinnedIn: `${period}:${pin.taskId}`,
    reference: summaryReference({
      period,
      revision,
      task: pin.taskId,
    }),
  }
  const reply = drawingReply(drawing)
  const places = numberedPlaces({ comments }).filter(({ comment }) => comment.messageId === reply)
  const marks = places.map(drawingMark)

  const warnings = useDrawingWarnings({
    address,
    version,
    base,
    phone,
    drafts,
    comments,
    drawing,
    change,
  })

  const comment = ({ place }: { place: Place }) => {
    const id = markPlace({
      drafts,
      drawing,
      place,
    })
    requestAnimationFrame(() => focusElement({ selector: `[data-comment-ref="${CSS.escape(id)}"] .composer-text` }))
  }

  const choose = ({ choice }: { choice: Choice }) => {
    if (choice.key) {
      markChoice({
        drafts,
        drawing,
        choice,
      })
    }
  }

  const [
    starts,
    setStarts,
  ] = useState(0)

  const startOver = () => {
    warnings.forgetPlace()
    setStarts(count => count + 1)
  }

  const commenting = base.mode === 'comment'
  const toggleComment = () => change({ base: { mode: commenting ? 'play' : 'comment' } })
  const controls = useRef<HTMLDivElement>(null)
  const press = useEffectEvent(({ event }: { event: KeyboardEvent }) => {
    if (event.defaultPrevented || !matchesShortcut({
      id: 'drawing-comment',
      event,
    })) {
      return
    }

    const target = event.target

    if (!(target instanceof Element) || !controls.current?.checkVisibility()) {
      return
    }

    const note = target.closest<HTMLElement>('[data-comment-ref]')?.dataset.commentRef

    if (!controls.current.contains(target) && !places.some(({ comment }) => comment.id === note)) {
      return
    }

    event.preventDefault()

    if (!event.repeat) {
      toggleComment()
    }
  })
  useEffect(
    () => {
      const chat = chatAround({ from: controls.current })

      if (!(chat instanceof HTMLElement)) {
        return
      }

      const keydown = (event: KeyboardEvent) => press({ event })
      chat.addEventListener(
        'keydown',
        keydown,
      )

      return () => chat.removeEventListener(
        'keydown',
        keydown,
      )
    },
    [address],
  )
  const computer = phone ? 'w-drawing-computer' : 'w-full'
  const width = base.width === 'phone' ? 'w-drawing-phone max-w-full' : computer

  if (!address) {
    const status = pages.loaded ? 'This drawing could not be opened.' : 'Loading drawing…'

    return <p role="status" className="text-meta text-muted">{pages.error || status}</p>
  }

  return (
    <>
      <div ref={controls} className="flex flex-wrap items-center gap-2">
        <DrawingBar base={base} version={version} change={change} />
        {warnings.control}
        <StartOverButton startOver={startOver} />
      </div>
      <div className="relative isolate flex overflow-x-auto rounded-lg border border-line bg-raised">
        <DrawingPage
          key={starts}
          title={pin.title}
          address={address}
          className={`mx-auto h-96 flex-none ${width}`}
          base={{
            scheme: base.scheme,
            commenting,
            marks,
          }}
          shownPlace={warnings.place}
          onPageOpened={warnings.pageOpened}
          onPlace={comment}
          onChoice={choose}
          onLost={lost}
          onEscape={() => change({ base: { mode: 'play' } })}
          onToggle={toggleComment}
        />
        {warnings.check}
      </div>
    </>
  )
}

export function SummaryDrawing({
  pin,
  owner,
  ...props
}: PinnedDrawing & { owner?: DrawingOwner }) {
  const [
    picked,
    setPicked,
  ] = useState<Partial<Base>>({})
  const change = ({ base }: { base: Partial<Base> }) => setPicked(current => ({
    ...current,
    ...base,
  }))
  const drawing = owner?.card.drawings?.find(item => item.name === pin.name)
  const saved = drawing?.versions.find(version =>
    version.number === pin.number && version.digest === pin.digest)

  return (
    <section className="mt-5 flex min-w-0 flex-col gap-2" aria-label={`Drawing ${pin.title}`}>
      <div className="flex flex-wrap items-center gap-2 text-ui">
        <TaskReference id={pin.taskId} />
        <h2 className="font-medium">{pin.title}</h2>
        <span className="text-meta text-muted">Version {pin.number}</span>
      </div>
      {owner && saved ? (
        <DrawingFrame
          key={`${pin.number}:${pin.digest}`}
          {...props}
          {...owner}
          pin={pin}
          version={saved}
          picked={picked}
          change={change}
        />
      ) : <p role="status" className="text-meta text-muted">This saved drawing version is unavailable.</p>}
    </section>
  )
}
