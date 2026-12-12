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
  return (
    <div
      className="comment-pill absolute z-5 mt-1.5 flex items-center gap-0.5 p-0.75 border border-gold-line rounded-lg bg-surface shadow-comment-pill whitespace-nowrap [&_.button]:min-h-6.5 [&_.button]:py-0.5 [&_.button]:px-2 [&_.button]:gap-1.25 [&_.button]:text-meta [&_.button:first-child]:text-gold [&_kbd]:py-0 [&_kbd]:px-1"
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
        Comment
        <kbd>↵</kbd>
      </SelectionActionButton>
      <span className="comment-pill-divider w-px self-stretch my-1 mx-px bg-line" />
      <SelectionActionButton
        aria-label="Quote selection"
        title="Shift+Enter"
        act={quote}
      >
        <Icon name="quote" size={ICON_SIZE.inline} />
        Quote
        <kbd>⇧↵</kbd>
      </SelectionActionButton>
      <span className="comment-pill-divider w-px self-stretch my-1 mx-px bg-line" />
      <VoiceControl
        chip
        voice={voice}
        label="Dictate comment on selection"
        className="[&_.button]:size-6.5! [&_.button]:min-h-6.5!"
      />
    </div>
  )
}
