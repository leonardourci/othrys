import { createPortal } from 'react-dom'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { SelectionActionButton } from './selection-action-button.tsx'
import { VoiceControl } from '#web-voice/voice-control.tsx'
import type { Voice } from '#web-voice/voice-input.ts'

export function CommentDock({
  host,
  passage,
  comment,
  quote,
  voice,
}: {
  host: Element
  passage: string
  comment(): void
  quote(): void
  voice: Voice
}) {
  return createPortal(
    <div
      className="comment-dock absolute inset-x-(--chat-inset) bottom-2 z-4 flex items-center gap-1.5 p-1.5 border border-gold-line rounded-xl bg-gold-wash [&_.button]:min-h-9 [&_.button]:shrink-0 [&_.button]:border-gold-line [&_.button]:bg-surface [&_.button]:px-3 [&_.button]:font-semibold [&_.button]:text-gold"
      role="group"
      aria-label="Selected text"
    >
      <span className="comment-dock-quote min-w-0 flex-1 truncate pl-1.5 text-meta text-muted">“{passage}”</span>
      <SelectionActionButton act={comment}>
        <Icon name="comment" size={ICON_SIZE.inline} />
        Comment
      </SelectionActionButton>
      <SelectionActionButton act={quote}>
        <Icon name="quote" size={ICON_SIZE.inline} />
        Quote
      </SelectionActionButton>
      <VoiceControl voice={voice} label="Dictate comment on selection" />
    </div>,
    host,
  )
}
