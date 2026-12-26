import type { Ref } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'
import { SelectionActionButton } from './selection-action-button.tsx'
import { VoiceControl } from '#web-voice/voice-control.tsx'
import { showsRecorder, type Voice } from '#web-voice/voice-input.ts'
import type { SelectionCopy } from './comment-dock.tsx'

export function CommentPill({
  ref,
  comment,
  quote,
  copy,
  voice,
}: {
  ref: Ref<HTMLDivElement>
  comment(): void
  quote(): void
  copy?: SelectionCopy
  voice: Voice
}) {
  const compact = voice.phase !== 'idle'
  const actionLabelClass = compact ? 'sr-only' : ''
  const shortcutClass = compact ? 'hidden' : ''

  return (
    <div
      className="comment-pill absolute z-5 mt-1.5 flex items-center gap-0.5 rounded-lg border border-gold-line bg-surface p-0.75 whitespace-nowrap shadow-comment-pill [&_kbd]:px-1 [&_kbd]:py-0 [&>.button]:min-h-6.5 [&>.button]:gap-1.25 [&>.button]:px-2 [&>.button]:py-0.5 [&>.button]:text-meta [&>.button:first-child]:text-gold"
      ref={ref}
      role="group"
      aria-label="Actions by selected text"
    >
      {!showsRecorder({ phase: voice.phase }) && (
        <>
          {copy && (
            <>
              <CopyButton
                key={copy.passage}
                label="Copy selection"
                caption={actionLabelClass}
                text={() => copy.passage}
                afterCopied={copy.afterCopied}
              />
              <span className="comment-pill-divider mx-px my-1 w-px self-stretch bg-line" />
            </>
          )}
          <SelectionActionButton
            aria-label="Comment on selection"
            title="Enter, or start typing"
            act={comment}
          >
            <Icon name="comment" size={ICON_SIZE.inline} />
            <span className={actionLabelClass}>Comment</span>
            <kbd className={shortcutClass}>↵</kbd>
          </SelectionActionButton>
          <span className="comment-pill-divider mx-px my-1 w-px self-stretch bg-line" />
          <SelectionActionButton
            aria-label="Quote selection"
            title="Shift+Enter"
            act={quote}
          >
            <Icon name="quote" size={ICON_SIZE.inline} />
            <span className={actionLabelClass}>Quote</span>
            <kbd className={shortcutClass}>⇧↵</kbd>
          </SelectionActionButton>
          <span className="comment-pill-divider mx-px my-1 w-px self-stretch bg-line" />
        </>
      )}
      <VoiceControl
        chip
        small
        voice={voice}
        label="Dictate comment on selection"
      />
    </div>
  )
}
