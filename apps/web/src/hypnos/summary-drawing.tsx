import { useState } from 'react'
import type { HypnosDrawing } from '#hypnos/page.ts'
import { knownCards } from '#tasks/select.ts'
import type { Card } from '#tasks/model.ts'
import { useDraftSnapshot, type ChatDrafts } from '#web-chat/chat-drafts.ts'
import { DrawingBar, shownScheme, type Base } from '#web-drawings/drawing-bar.tsx'
import { DrawingPage, type Place } from '#web-drawings/drawing-page.tsx'
import { markChoice, markPlace, numberedPlaces } from '#web-drawings/drawing-notes.tsx'
import { useDrawingPages } from '#web-drawings/use-addresses.ts'
import { phoneLayout } from '#web-shared/card-sizing.ts'
import { useWorkspaceViewport } from '#web-app/workspace-viewport.tsx'
import { focusElement } from '#web-shared/ui/focus.ts'
import { TaskReference } from '#web-tasks/task-reference.tsx'
import { useHypnosView } from './view.tsx'

interface PinnedDrawing {
  pin: HypnosDrawing
  reference: string
  drafts: ChatDrafts
}

function DrawingFrame({
  pin,
  reference,
  drafts,
  card,
  titanId,
  connected,
}: PinnedDrawing & {
  card: Card
  titanId: string
  connected: boolean
}) {
  const view = useHypnosView()
  const pages = useDrawingPages({
    card,
    titanId,
    connected,
    wanted: true,
    command: view.commandFor({ id: titanId }),
  })
  const address = pages.address({
    name: pin.name,
    version: pin.number,
  })
  const phone = phoneLayout({ width: useWorkspaceViewport().width })
  const [
    choice,
    setChoice,
  ] = useState<Partial<Base>>({})
  const base: Base = {
    mode: 'play',
    width: phone ? 'phone' : 'computer',
    scheme: shownScheme(),
    ...choice,
  }
  const { comments } = useDraftSnapshot({ drafts })
  const drawing = {
    name: pin.name,
    title: pin.title,
    version: pin.number,
    reference,
  }
  const marks = numberedPlaces({ comments })
    .filter(({ comment }) => comment.reference === reference && comment.drawing?.name === pin.name
      && comment.drawing.version === pin.number)
    .map(({
      comment,
      number,
    }) => ({
      selector: comment.drawing!.selector,
      words: comment.quote,
      number,
    }))

  const comment = ({ place }: { place: Place }) => {
    const id = markPlace({
      drafts,
      drawing,
      place,
    })
    requestAnimationFrame(() => focusElement({ selector: `[data-comment-ref="${CSS.escape(id)}"] .composer-text` }))
  }

  const commenting = base.mode === 'comment'
  const computer = phone ? 'w-drawing-computer' : 'w-full'
  const width = base.width === 'phone' ? 'w-drawing-phone max-w-full' : computer

  if (!address) {
    const waiting = connected && !pages.loaded && !pages.error
    const status = waiting ? 'Loading drawing…' : 'This drawing could not be opened.'

    return <p role="status" className="text-meta text-muted">{pages.error || status}</p>
  }

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <DrawingBar
          base={base}
          change={({ base: next }) => setChoice(current => ({
            ...current,
            ...next,
          }))}
        />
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
          onChoice={({ choice }) => markChoice({
            drafts,
            drawing,
            choice,
          })}
          onEscape={() => setChoice({
            ...choice,
            mode: 'play',
          })}
          onToggle={() => setChoice({
            ...choice,
            mode: commenting ? 'play' : 'comment',
          })}
        />
      </div>
    </>
  )
}

export function SummaryDrawing({
  pin,
  ...props
}: PinnedDrawing) {
  const view = useHypnosView()
  const owner = view.workspaces?.find(workspace =>
    knownCards({ state: workspace.state })[pin.taskId])
  const card = owner && knownCards({ state: owner.state })[pin.taskId]
  const drawing = card?.drawings?.find(item => item.name === pin.name)
  const saved = drawing?.versions.some(version =>
    version.number === pin.number && version.digest === pin.digest)

  return (
    <section className="mt-5 flex min-w-0 flex-col gap-2" aria-label={`Drawing ${pin.title}`}>
      <div className="flex flex-wrap items-center gap-2 text-ui">
        <TaskReference id={pin.taskId} />
        <h2 className="font-medium">{pin.title}</h2>
        <span className="text-meta text-muted">Version {pin.number}</span>
      </div>
      {owner && card && saved
        ? (
          <DrawingFrame
            {...props}
            pin={pin}
            card={card}
            titanId={owner.navigation.titanId}
            connected={owner.connected}
          />
        )
        : <p role="status" className="text-meta text-muted">This saved drawing version is unavailable.</p>}
    </section>
  )
}
