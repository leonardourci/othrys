import { ICON_SIZE } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { useEffect,useRef,useState } from 'react'
import type { ChatDrafts } from './chat-drafts.ts'
import { ComposerField,type ComposerFieldHandle } from './composer-field.tsx'
import { InlineButton } from '#web-shared/ui/controls.tsx'
import { markdownText } from './markdown-text.ts'
import { commentContext, quoteSnippet, type ChatComment } from './chat.ts'
import { COMMENT_FOCUS } from './comment-motion.ts'
import { draftView } from './draft.ts'
import { CommentNumber } from './comment-number.tsx'
import { useFieldVoice } from './composer-voice.ts'
import { VoiceControl } from '#web-voice/voice-control.tsx'

const FOLDED_CONTEXT_LENGTH = 40

function isQuoteTarget({ target }: { target: EventTarget }) {
  return target instanceof Element && target.closest('.comment-quote') !== null
}

function CommentQuote({ comment }: { comment: ChatComment }) {
  const [
    open,
    setOpen,
  ] = useState(false)
  const {
    before,
    match,
    after,
  } = quoteSnippet({
    quote: comment.quote,
    start: comment.start,
    context: markdownText({ text: commentContext({ comment }) ?? '' }),
  })
  const clipContext = !open && before.length > FOLDED_CONTEXT_LENGTH
  const lead = clipContext ? `…${before.slice(-FOLDED_CONTEXT_LENGTH)}` : before

  return (
    <InlineButton
      className="comment-quote block cursor-pointer overflow-hidden text-muted text-meta leading-detail text-ellipsis whitespace-nowrap aria-expanded:whitespace-normal aria-expanded:wrap-anywhere [&_mark]:py-0 [&_mark]:px-px [&_mark]:rounded-xs [&_mark]:bg-(--comment-highlight) [&_mark]:text-ink"
      aria-expanded={open}
      onClick={() => setOpen(expanded => !expanded)}
    >
      {lead}
      <mark>{match}</mark>
      {after}
    </InlineButton>
  )
}

export function MessageComment({
  comment,
  number,
  drafts,
  remove,
  inline = false,
  release,
  show,
}: {
  drafts: ChatDrafts
  comment: ChatComment
  number: number
  remove(): void
  inline?: boolean
  release?(): void
  show?(): void
}) {
  const field = useRef<ComposerFieldHandle>(null)
  const card = useRef<HTMLDivElement>(null)
  const voice = useFieldVoice({
    field,
    scope: card,
  })
  const read = () => drafts.read().comments.find(item => item.id === comment.id)?.text
    ?? comment.text
  useEffect(
    () => drafts.subscribe(() => {
      const editor = field.current
      const text = read()

      if (editor && editor.read() !== text) {
        editor.write({
          text,
          caret: draftView({ text }).display.length,
        })
      }
    }),
    [
      drafts,
      comment.id,
    ],
  )

  const idle = voice.phase === 'idle'
  const microphone = <VoiceControl voice={voice} label="Dictate comment" small />

  return (
    <div
      ref={card}
      className="comment-card [transition:var(--transition-comment-card)] relative flex flex-col gap-0.75 mt-1.5 mx-0 mb-2.5 py-1.5 pr-1.5 pl-2.5 border border-line border-l-2 border-l-gold rounded-lg bg-raised text-ui select-none data-emphasis:bg-comment-card-emphasis data-emphasis:border-gold data-emphasis:shadow-comment-emphasis focus-within:border-gold-line focus-within:border-l-gold data-jump:after:content-[''] data-jump:after:absolute data-jump:after:inset-0 data-jump:after:rounded-[inherit] data-jump:after:pointer-events-none data-jump:after:bg-(--comment-jump-highlight) data-jump:after:shadow-comment-jump data-jump:after:animate-comment-jump motion-reduce:data-jump:after:animate-none motion-reduce:data-jump:after:opacity-50 motion-reduce:transition-none in-[.comments-dialog]:my-1"
      data-comment-id={inline ? comment.id : undefined}
      data-comment-number={number}
      data-comment-ref={comment.id}
      onMouseDown={event => {
        if (isQuoteTarget({ target: event.target })) {
          event.preventDefault()
        }
      }}
      onClick={({ target }) => {
        if (isQuoteTarget({ target })) {
          return
        }

        document.dispatchEvent(new CustomEvent(
          COMMENT_FOCUS,
          { detail: comment.id },
        ))
      }}
      onBlur={event => {
        const focusStayedInComment = event.currentTarget.contains(event.relatedTarget)

        if (document.hasFocus() && !focusStayedInComment) {
          release?.()
        }
      }}
      role="group"
      aria-label={`Comment ${number}`}
    >
      <div className="comment-heading flex items-start gap-1.5 min-w-0 [&_.comment-quote]:flex-1 [&_.comment-quote]:min-w-0">
        <CommentNumber number={number} />
        <CommentQuote comment={comment} />
        {idle && microphone}
        {show && (
          <IconButton
            size="small"
            icon="external"
            iconSize={ICON_SIZE.inline}
            label="Show in chat"
            title="Show in chat"
            onClick={show}
          />
        )}
        <IconButton
          size="small"
          icon="close"
          iconSize={ICON_SIZE.inline}
          label="Remove comment"
          onClick={remove}
        />
      </div>
      <div className="comment-row flex flex-col gap-1.5">
        <ComposerField
          ref={field}
          className="comment-note w-full"
          placeholder="Comment…"
          label="Comment on selected text"
          value={read()}
          change={({ text }) => drafts.editComment({
            id: comment.id,
            text,
          })}
        />
        {!idle && <div className="self-end">{microphone}</div>}
      </div>
    </div>
  )
}
