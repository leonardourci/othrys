import type { Ref } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { SelectionActionButton } from './selection-action-button.tsx'
import { VoiceControl } from '#web-voice/voice-control.tsx'
import type { Voice } from '#web-voice/voice-input.ts'

export function CommentPill({
  ref,
  comment,
  quote,
  voice,
}: {
  ref: Ref<HTMLDivElement>
  comment(): void
  quote(): void
  voice: Voice
}) {
  // While dictating, the toolbar drops its labels and key chips so the recording controls fit down to 320 px.
  const compact = voice.phase !== 'idle'
  const hidden = compact ? 'sr-only' : ''

  return (
    <div
      className="comment-pill absolute z-5 mt-1.5 flex items-center gap-0.5 p-0.75 border border-gold-line rounded-lg bg-surface shadow-comment-pill whitespace-nowrap [&>.button]:min-h-6.5 [&>.button]:py-0.5 [&>.button]:px-2 [&>.button]:gap-1.25 [&>.button]:text-meta [&>.button:first-child]:text-gold [&_kbd]:py-0 [&_kbd]:px-1"
      ref={ref}
      role="group"
      aria-label="Actions by selected text"
    >
      <SelectionActionButton
        aria-label="Comment on selection"
        title="Enter, or start typing"
        act={comment}
      >
        <Icon name="comment" size={ICON_SIZE.inline} />
        <span className={hidden}>Comment</span>
        <kbd className={compact ? 'hidden' : ''}>↵</kbd>
      </SelectionActionButton>
      <span className="comment-pill-divider w-px self-stretch my-1 mx-px bg-line" />
      <SelectionActionButton
        aria-label="Quote selection"
        title="Shift+Enter"
        act={quote}
      >
        <Icon name="quote" size={ICON_SIZE.inline} />
        <span className={hidden}>Quote</span>
        <kbd className={compact ? 'hidden' : ''}>⇧↵</kbd>
      </SelectionActionButton>
      <span className="comment-pill-divider w-px self-stretch my-1 mx-px bg-line" />
      <VoiceControl
        chip
        small
        voice={voice}
        label="Dictate comment on selection"
        className="[&>.button]:size-6.5! [&>.button]:min-h-6.5!"
      />
    </div>
  )
}
