import { useRef, useState } from 'react'
import type { HypnosDrawing } from '#hypnos/page.ts'
import type { Card } from '#tasks/model.ts'
import { useDraftSnapshot, type ChatDrafts } from '#web-chat/chat-drafts.ts'
import { DrawingBar, shownScheme, type Base } from '#web-drawings/drawing-bar.tsx'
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
  card,
  titanId,
  connected,
}: PinnedDrawing & DrawingOwner) {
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
  const [
    picked,
    setPicked,
  ] = useState<Partial<Base>>({})
  const base: Base = {
    mode: 'play',
    width: phone ? 'phone' : 'computer',
    scheme: shownScheme(),
    ...picked,
  }
  const change = ({ base: next }: { base: Partial<Base> }) => setPicked(current => ({
    ...current,
    ...next,
  }))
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
  const marks = numberedPlaces({ comments })
    .filter(({ comment }) => comment.messageId === drawingReply(drawing))
    .map(drawingMark)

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

  const commenting = base.mode === 'comment'
  const toggleComment = () => change({ base: { mode: commenting ? 'play' : 'comment' } })
  const computer = phone ? 'w-drawing-computer' : 'w-full'
  const width = base.width === 'phone' ? 'w-drawing-phone max-w-full' : computer

  if (!address) {
    const status = pages.loaded ? 'This drawing could not be opened.' : 'Loading drawing…'

    return <p role="status" className="text-meta text-muted">{pages.error || status}</p>
  }

  return (
    <>
      <div
        className="flex flex-wrap gap-2"
        onKeyDown={event => {
          if (!matchesShortcut({
            id: 'drawing-comment',
            event: event.nativeEvent,
          })) {
            return
          }

          event.preventDefault()

          if (!event.repeat) {
            toggleComment()
          }
        }}
      >
        <DrawingBar base={base} change={change} />
      </div>
      <div className="flex overflow-x-auto rounded-lg border border-line bg-raised">
        <DrawingPage
          title={pin.title}
          address={address}
          className={`mx-auto h-96 flex-none ${width}`}
          base={{
            scheme: base.scheme,
            commenting,
            marks,
          }}
          onPlace={comment}
          onChoice={choose}
          onEscape={() => change({ base: { mode: 'play' } })}
          onToggle={toggleComment}
        />
      </div>
    </>
  )
}

export function SummaryDrawing({
  pin,
  owner,
  ...props
}: PinnedDrawing & { owner?: DrawingOwner }) {
  const drawing = owner?.card.drawings?.find(item => item.name === pin.name)
  const saved = drawing?.versions.some(version =>
    version.number === pin.number && version.digest === pin.digest)

  return (
    <section className="mt-5 flex min-w-0 flex-col gap-2" aria-label={`Drawing ${pin.title}`}>
      <div className="flex flex-wrap items-center gap-2 text-ui">
        <TaskReference id={pin.taskId} />
        <h2 className="font-medium">{pin.title}</h2>
        <span className="text-meta text-muted">Version {pin.number}</span>
      </div>
      {owner && saved
        ? <DrawingFrame {...props} {...owner} pin={pin} />
        : <p role="status" className="text-meta text-muted">This saved drawing version is unavailable.</p>}
    </section>
  )
}
