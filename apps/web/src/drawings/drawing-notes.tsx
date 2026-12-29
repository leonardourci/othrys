import { useContext, useEffect, useEffectEvent } from 'react'
import { COMMENT_FOCUS } from '#web-chat/comment-motion.ts'
import { useDraftSnapshot, type ChatDrafts } from '#web-chat/chat-drafts.ts'
import { commentUpdates, orderedComments, sendableComment, type ChatComment } from '#web-chat/chat.ts'
import { MessageComment } from '#web-chat/message-comment.tsx'
import type { Choice, Mark, Place } from './drawing-page.tsx'
import { ShowPlaceContext } from './show-place.ts'
import { phoneLayout } from '#web-shared/card-sizing.ts'
import { useWorkspaceViewport } from '#web-app/workspace-viewport.tsx'

export const drawingReply = ({
  name,
  version,
  pinnedIn,
}: ShownDrawing) => `drawing:${name}:${version}${pinnedIn ? `:${pinnedIn}` : ''}`

export function numberedPlaces({ comments }: { comments: ChatComment[] }) {
  return orderedComments({ comments: comments.filter(({ drawing }) => drawing) }).map((
    comment,
    index,
  ) => ({
    comment,
    number: index + 1,
  }))
}

export function drawingMark({
  comment,
  number,
}: {
  comment: ChatComment
  number: number
}): Mark {
  return {
    selector: comment.drawing!.selector,
    words: comment.quote,
    number,
  }
}

interface ShownDrawing {
  pinnedIn?: string
  reference?: string
  name: string
  title: string
  version: number
}

function putComment({
  drafts,
  drawing,
  place: {
    words,
    ...where
  },
  known,
  text = '',
  choice,
}: {
  drafts: ChatDrafts
  drawing: ShownDrawing
  place: Place
  known?: ChatComment
  text?: string
  choice?: Pick<Choice, 'key' | 'text'>
}): string {
  const others = drafts.read().comments.filter(comment => comment.id !== known?.id
    && (!comment.drawing || sendableComment({ comment })))
  const last = Math.max(
    -1,
    ...others.filter(({ drawing: marked }) => marked).map(({ offset }) => offset),
  )
  const {
    name,
    title,
    version,
    reference,
  } = drawing
  const messageId = drawingReply(drawing)
  const comment: ChatComment = {
    id: crypto.randomUUID(),
    block: 0,
    offset: last + 1,
    ...known,
    reference: known?.messageId === messageId ? known.reference : reference,
    messageId,
    quote: words,
    text,
    drawing: {
      name,
      title,
      version,
      ...where,
      choice,
    },
  }
  drafts.setComments({
    items: [
      ...others,
      comment,
    ],
  })

  return comment.id
}

export function markPlace({
  drafts,
  drawing,
  place,
}: {
  drafts: ChatDrafts
  drawing: ShownDrawing
  place: Place
}): string {
  const known = drafts.read().comments.find(comment => comment.messageId === drawingReply(drawing)
    && comment.drawing?.selector === place.selector && comment.quote === place.words)

  return known?.id ?? putComment({
    drafts,
    drawing,
    place,
  })
}

function replaceChoiceKeepingWords({
  written,
  before,
  chosen,
}: {
  written: string
  before?: string
  chosen: string
}): string {
  if (before && written.includes(before)) {
    return written.replace(
      before,
      () => chosen,
    ).trim()
  }

  return [
    chosen,
    written,
  ].filter(Boolean).join('\n')
}

export function markChoice({
  drafts,
  drawing,
  choice: {
    key,
    text: chosen,
    place,
  },
}: {
  drafts: ChatDrafts
  drawing: ShownDrawing
  choice: Choice
}): void {
  const known = drafts.read().comments.find(({
    drawing: marked,
    messageId,
  }) => {
    if (marked?.choice?.key !== key || marked.name !== drawing.name) {
      return false
    }

    return !drawing.pinnedIn || messageId === drawingReply({
      ...drawing,
      version: marked.version,
    })
  })
  const text = replaceChoiceKeepingWords({
    written: known?.text ?? '',
    before: known?.drawing?.choice?.text,
    chosen,
  })

  if (known && !text && !known.images?.length) {
    drafts.setComments({
      items: drafts.read().comments.filter(comment => comment.id !== known.id),
    })
  } else if (known || text) {
    putComment({
      drafts,
      drawing,
      place,
      known,
      text,
      choice: {
        key,
        text: chosen,
      },
    })
  }
}

export function DrawingNotes({ drafts }: { drafts: ChatDrafts }) {
  const { comments } = useDraftSnapshot({ drafts })
  const showPlace = useContext(ShowPlaceContext)
  const chatBesideDrawing = !phoneLayout({ width: useWorkspaceViewport().width })
  const places = numberedPlaces({ comments })
  const { remove } = commentUpdates({
    read: () => drafts.read().comments,
    write: drafts.setComments,
  })

  const show = ({ id }: { id: string }) => {
    const comment = drafts.read().comments.find(comment => comment.id === id)

    if (comment?.drawing) {
      showPlace?.({
        place: comment.drawing,
        words: comment.quote,
      })
    }
  }

  const showWhenChatBesideDrawing = useEffectEvent(({ detail }: CustomEvent<string>) => {
    if (chatBesideDrawing) {
      show({ id: detail })
    }
  })
  useEffect(
    () => {
      const controller = new AbortController()
      document.addEventListener(
        COMMENT_FOCUS,
        event => showWhenChatBesideDrawing(event as CustomEvent<string>),
        { signal: controller.signal },
      )

      return () => controller.abort()
    },
    [],
  )

  return places.length > 0 && (
    <div role="group" aria-label="Comments on the drawing" className="mx-(--chat-inset) flex max-h-1/2 flex-col gap-1.5 overflow-auto py-1.5 [&_.comment-card]:m-0">
      {places.map(({
        comment,
        number,
      }) => (
        <MessageComment
          key={comment.id}
          comment={comment}
          drafts={drafts}
          number={number}
          remove={() => remove({ id: comment.id })}
          show={showPlace ? () => show({ id: comment.id }) : undefined}
          showLabel="Show in the drawing"
        />
      ))}
    </div>
  )
}
