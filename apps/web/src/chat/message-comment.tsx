import { ICON_SIZE } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { useEffect,useRef,useState,type KeyboardEvent } from 'react'
import type { ChatDrafts } from './chat-drafts.ts'
import { ComposerField,type ComposerFieldHandle } from './composer-field.tsx'
import { InlineButton } from '#web-shared/ui/controls.tsx'
import { matchesShortcut } from '#web-shared/shortcuts.ts'
import { focusChatComposer } from './composer-shortcut.ts'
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

function isHeadingButton({ target }: { target: EventTarget }) {
  return target instanceof Element && target.closest('.comment-heading button') !== null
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
      className="comment-quote block cursor-pointer overflow-hidden text-meta leading-detail text-ellipsis whitespace-nowrap text-muted aria-expanded:wrap-anywhere aria-expanded:whitespace-normal [&_mark]:rounded-xs [&_mark]:bg-(--comment-highlight) [&_mark]:px-px [&_mark]:py-0 [&_mark]:text-ink"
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
  focus,
  release,
  finish = () => focusChatComposer({ from: document.activeElement }),
  show,
  showLabel = 'Show in chat',
}: {
  drafts: ChatDrafts
  comment: ChatComment
  number: number
  remove(): void
  inline?: boolean
  focus?(): void
  release?(): void
  finish?(): void
  show?(): void
  showLabel?: string
}) {
  const field = useRef<ComposerFieldHandle>(null)
  const card = useRef<HTMLDivElement>(null)
  const read = () => drafts.read().comments.find(item => item.id === comment.id)?.text
    ?? comment.text
  const change = ({ text }: { text: string }) => drafts.editComment({
    id: comment.id,
    text,
  })
  const voice = useFieldVoice({
    field,
    scope: card,
    drafts,
    read,
    change,
    surface: 'comment',
  })

  const finishOnShortcut = ({ event }: { event: KeyboardEvent }) => {
    if (matchesShortcut({
      id: 'other-send',
      event: event.nativeEvent,
    })) {
      event.preventDefault()
      finish()
    }
  }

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

  return (
    <div
      ref={card}
      className="comment-card relative mx-0 mt-1.5 mb-2.5 flex flex-col gap-0.75 rounded-lg border border-l-2 border-line border-l-gold bg-raised py-1.5 pr-1.5 pl-2.5 text-ui select-none transition-comment-card focus-within:border-gold-line focus-within:border-l-gold in-[.comments-dialog]:my-1 data-emphasis:border-gold data-emphasis:bg-comment-card-emphasis data-emphasis:shadow-comment-emphasis data-jump:after:pointer-events-none data-jump:after:absolute data-jump:after:inset-0 data-jump:after:animate-comment-jump data-jump:after:rounded-inherit data-jump:after:bg-(--comment-jump-highlight) data-jump:after:shadow-comment-jump data-jump:after:content-empty motion-reduce:transition-none motion-reduce:data-jump:after:animate-none motion-reduce:data-jump:after:opacity-50"
      data-comment-id={inline ? comment.id : undefined}
      data-comment-number={number}
      data-comment-ref={comment.id}
      onFocus={focus}
      onMouseDown={event => {
        if (isHeadingButton({ target: event.target })) {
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
      <div className="comment-heading flex min-w-0 items-start gap-1.5 [&_.comment-quote]:min-w-0 [&_.comment-quote]:flex-1">
        <CommentNumber number={number} />
        <CommentQuote comment={comment} />
        <VoiceControl
          voice={voice}
          label="Dictate comment"
          className="shrink-0"
          small
        />
        {show && (
          <IconButton
            size="small"
            icon="external"
            iconSize={ICON_SIZE.inline}
            label={showLabel}
            title={showLabel}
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
          change={change}
          onKeyDown={finishOnShortcut}
        />
      </div>
    </div>
  )
}
