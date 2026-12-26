import { createPortal } from 'react-dom'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'
import { SelectionActionButton } from './selection-action-button.tsx'
import { VoiceControl } from '#web-voice/voice-control.tsx'
import { showsRecorder, type Voice } from '#web-voice/voice-input.ts'

export type SelectionCopy = {
  passage: string
  afterCopied(): void
}

export function CommentDock({
  host,
  passage,
  comment,
  quote,
  copy,
  voice,
}: {
  host: Element
  passage: string
  comment(): void
  quote(): void
  copy?: SelectionCopy
  voice: Voice
}) {
  const compact = voice.phase !== 'idle'
  const label = compact ? 'sr-only' : ''

  return createPortal(
    <div
      className="comment-dock absolute inset-x-(--chat-inset) bottom-2 z-4 flex items-center gap-1.5 rounded-xl border border-gold-line bg-gold-wash p-1.5 [&>.button]:min-h-9 [&>.button]:shrink-0 [&>.button]:border-gold-line [&>.button]:bg-surface [&>.button]:px-3 [&>.button]:font-bold [&>.button]:text-gold"
      role="group"
      aria-label="Selected text"
    >
      <span className="comment-dock-quote min-w-0 flex-1 truncate pl-1.5 text-meta text-muted max-phone:hidden">“{passage}”</span>
      {!showsRecorder({ phase: voice.phase }) && (
        <>
          {copy && (
            <CopyButton
              key={copy.passage}
              label="Copy"
              caption={label}
              text={() => copy.passage}
              afterCopied={copy.afterCopied}
            />
          )}
          <SelectionActionButton act={comment}>
            <Icon name="comment" size={ICON_SIZE.inline} />
            <span className={label}>Comment</span>
          </SelectionActionButton>
          <SelectionActionButton act={quote}>
            <Icon name="quote" size={ICON_SIZE.inline} />
            <span className={label}>Quote</span>
          </SelectionActionButton>
        </>
      )}
      <span className="ml-auto" />
      <VoiceControl voice={voice} label="Dictate comment on selection" />
    </div>,
    host,
  )
}
