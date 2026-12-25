import { useDraftSnapshot, type ChatDrafts } from '#web-chat/chat-drafts.ts'
import { commentUpdates, orderedComments, sendableComment, type ChatComment } from '#web-chat/chat.ts'
import { MessageComment } from '#web-chat/message-comment.tsx'
import type { Place } from './drawing-page.tsx'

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

export function markPlace({
  drafts,
  drawing,
  place,
}: {
  drafts: ChatDrafts
  drawing: {
    name: string
    title: string
    version: number
  }
  place: Place
}): string {
  const { comments } = drafts.read()
  const messageId = drawingReply(drawing)
  const known = comments.find(comment => comment.messageId === messageId
    && comment.drawing?.selector === place.selector)

  if (known) {
    return known.id
  }

  const id = crypto.randomUUID()
  const kept = comments.filter(comment => !comment.drawing || sendableComment({ comment }))
  const last = Math.max(
    -1,
    ...kept.filter(({ drawing: marked }) => marked).map(({ offset }) => offset),
  )
  drafts.setComments({
    items: [
      ...kept,
      {
        id,
        messageId,
        block: 0,
        offset: last + 1,
        quote: place.words,
        text: '',
        drawing: {
          ...drawing,
          selector: place.selector,
        },
      },
    ],
  })

  return id
}

export function DrawingNotes({ drafts }: { drafts: ChatDrafts }) {
  const { comments } = useDraftSnapshot({ drafts })
  const places = numberedPlaces({ comments })
  const { remove } = commentUpdates({
    read: () => drafts.read().comments,
    write: drafts.setComments,
  })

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
        />
      ))}
    </div>
  )
}
