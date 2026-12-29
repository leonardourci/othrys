import { useContext, useEffect, useEffectEvent } from 'react'
import { COMMENT_FOCUS } from '#web-chat/comment-motion.ts'
import { useDraftSnapshot, type ChatDrafts } from '#web-chat/chat-drafts.ts'
import { commentUpdates, orderedComments, sendableComment, type ChatComment } from '#web-chat/chat.ts'
import { MessageComment } from '#web-chat/message-comment.tsx'
import type { Choice, Place } from './drawing-page.tsx'
import { ShowPlaceContext } from './show-place.ts'
import { phoneLayout } from '#web-shared/card-sizing.ts'
import { useWorkspaceViewport } from '#web-app/workspace-viewport.tsx'

const drawingReply = ({
  name,
  version,
}: {
  name: string
  version: number
}) => `drawing:${name}:${version}`

export function numberedPlaces({ comments }: { comments: ChatComment[] }) {
  return orderedComments({ comments: comments.filter(({ drawing }) => drawing) }).map((
    comment,
    index,
  ) => ({
    comment,
    number: index + 1,
  }))
}

interface ShownDrawing {
  name: string
  title: string
  version: number
}

const commentOn = ({
  comments,
  drawing,
  place,
}: {
  comments: ChatComment[]
  drawing: ShownDrawing
  place: Place
}) => comments.find(comment => comment.messageId === drawingReply(drawing)
  && comment.drawing?.selector === place.selector && comment.quote === place.words)

const placed = ({
  drawing,
  place,
}: {
  drawing: ShownDrawing
  place: Place
}) => {
  const {
    words,
    ...where
  } = place

  return {
    messageId: drawingReply(drawing),
    quote: words,
    drawing: {
      ...drawing,
      ...where,
    },
  }
}

function addComment({
  drafts,
  drawing,
  place,
  text = '',
  choice,
}: {
  drafts: ChatDrafts
  drawing: ShownDrawing
  place: Place
  text?: string
  choice?: Pick<Choice, 'key' | 'text'>
}): string {
  const id = crypto.randomUUID()
  const kept = drafts.read().comments
    .filter(comment => !comment.drawing || sendableComment({ comment }))
  const last = Math.max(
    -1,
    ...kept.filter(({ drawing: marked }) => marked).map(({ offset }) => offset),
  )
  const {
    drawing: where,
    ...comment
  } = placed({
    drawing,
    place,
  })
  drafts.setComments({
    items: [
      ...kept,
      {
        ...comment,
        id,
        block: 0,
        offset: last + 1,
        text,
        drawing: {
          ...where,
          choice,
        },
      },
    ],
  })

  return id
}

export const markPlace = ({
  drafts,
  drawing,
  place,
}: {
  drafts: ChatDrafts
  drawing: ShownDrawing
  place: Place
}): string => commentOn({
  comments: drafts.read().comments,
  drawing,
  place,
})?.id ?? addComment({
  drafts,
  drawing,
  place,
})

// What the owner wrote around the earlier choice stays.
function withChoice({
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
  const { comments } = drafts.read()
  const known = comments.find(({ drawing: marked }) => marked?.name === drawing.name
    && marked.choice?.key === key)
  const choice = chosen ? {
    key,
    text: chosen,
  } : undefined

  if (!known) {
    if (choice) {
      addComment({
        drafts,
        drawing,
        place,
        text: chosen,
        choice,
      })
    }

    return
  }

  const {
    drawing: where,
    ...comment
  } = placed({
    drawing,
    place,
  })
  const answered: ChatComment = {
    ...known,
    ...comment,
    text: withChoice({
      written: known.text,
      before: known.drawing?.choice?.text,
      chosen,
    }),
    drawing: {
      ...where,
      choice,
    },
  }
  drafts.setComments({
    items: comments.map(comment => comment === known ? answered : comment)
      .filter(comment => comment !== answered || sendableComment({ comment })),
  })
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

  // A press anywhere on a comment shows its place, except where that would put the drawing over the comment.
  const press = useEffectEvent(({ detail }: CustomEvent<string>) => {
    if (chatBesideDrawing) {
      show({ id: detail })
    }
  })
  useEffect(
    () => {
      const controller = new AbortController()
      document.addEventListener(
        COMMENT_FOCUS,
        event => press(event as CustomEvent<string>),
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
          show={() => show({ id: comment.id })}
          showLabel="Show in the drawing"
        />
      ))}
    </div>
  )
}
