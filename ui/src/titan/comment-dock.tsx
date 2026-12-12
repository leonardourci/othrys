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
  // While dictating, the toolbar keeps only icons so the recording controls fit down to 320 px.
  const compact = voice.phase !== 'idle'
  const label = compact ? 'sr-only' : ''

  return createPortal(
    <div
      className="comment-dock absolute inset-x-(--chat-inset) bottom-2 z-4 flex items-center gap-1.5 p-1.5 border border-gold-line rounded-xl bg-gold-wash [&>.button]:min-h-9 [&>.button]:shrink-0 [&>.button]:border-gold-line [&>.button]:bg-surface [&>.button]:px-3 [&>.button]:font-semibold [&>.button]:text-gold"
      role="group"
      aria-label="Selected text"
    >
      <span className="comment-dock-quote min-w-0 flex-1 truncate pl-1.5 text-meta text-muted max-phone:hidden">“{passage}”</span>
      <SelectionActionButton act={comment}>
        <Icon name="comment" size={ICON_SIZE.inline} />
        <span className={label}>Comment</span>
      </SelectionActionButton>
      <SelectionActionButton act={quote}>
        <Icon name="quote" size={ICON_SIZE.inline} />
        <span className={label}>Quote</span>
      </SelectionActionButton>
      <span className="ml-auto" />
      <VoiceControl voice={voice} label="Dictate comment on selection" />
    </div>,
    host,
  )
}
