import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { useEffect,useRef,type KeyboardEvent } from 'react'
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

const pressedIn = ({
  target,
  part,
}: {
  target: EventTarget
  part: string
}) => target instanceof Element && target.closest(part) !== null

function CommentTopLine({
  comment,
  number,
  show,
  showIn,
}: {
  comment: ChatComment
  number: number
  show?(): void
  showIn: string
}) {
  const [
    open,
    toggleOpen,
  ] = useDisclosure({ initial: false })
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
      className="comment-top-line group/line flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 aria-expanded:items-start touch:-my-0.75 touch:min-h-11"
      aria-expanded={show ? undefined : open}
      aria-label={show && `Show ${comment.quote} in ${showIn}`}
      data-shows-place={show ? true : undefined}
      onClick={show ?? (() => toggleOpen())}
    >
      <CommentNumber number={number} />
      <span className="comment-quote min-w-0 flex-1 truncate text-meta leading-detail text-muted group-hover/line:text-ink group-aria-expanded/line:wrap-anywhere group-aria-expanded/line:whitespace-normal [&_mark]:rounded-xs [&_mark]:bg-(--comment-highlight) [&_mark]:px-px [&_mark]:py-0 [&_mark]:text-ink group-data-shows-place/line:[&_mark]:underline group-data-shows-place/line:[&_mark]:underline-offset-3">
        {lead}
        <mark>{match}</mark>
        {after}
      </span>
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
  showIn = 'the chat',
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
  showIn?: string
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
        if (pressedIn({
          target: event.target,
          part: '.comment-heading button',
        })) {
          event.preventDefault()
        }
      }}
      onClick={({ target }) => {
        if (pressedIn({
          target,
          part: '.comment-heading',
        })) {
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
      <div className="comment-heading flex min-w-0 items-center gap-1.5 has-aria-expanded:items-start">
        <CommentTopLine
          comment={comment}
          number={number}
          show={show}
          showIn={showIn}
        />
        <VoiceControl
          voice={voice}
          label="Dictate comment"
          className="shrink-0"
          small
        />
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
