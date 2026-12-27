import { useRef, type Ref, type RefObject } from 'react'
import { useTouch } from '#web-shared/screen.ts'
import { useVoiceInput } from '#web-voice/voice-input.ts'
import { useVoiceShortcut } from '#web-voice/voice-shortcut.ts'
import { CommentDock, type SelectionCopy } from './comment-dock.tsx'
import { CommentPill } from './comment-pill.tsx'
import { selectedPassage, type CommentPassage } from './message-selection.ts'

export function SelectionToolbar({
  root,
  pill,
  viewport,
  selection,
  comment,
  quote,
  copy,
  addComment,
  notify,
}: {
  root: RefObject<HTMLElement | null>
  pill: Ref<HTMLDivElement>
  viewport: Element | null
  selection: CommentPassage | null
  comment(): void
  quote(): void
  copy?: Pick<SelectionCopy, 'afterCopied'>
  addComment({
    quote,
    text,
  }: {
    quote: CommentPassage
    text: string
  }): void
  notify({ text }: { text: string }): void
}) {
  const touch = useTouch()
  const dictated = useRef<CommentPassage | null>(null)
  const livePassage = () => selectedPassage({ messages: root.current })
  const voice = useVoiceInput<CommentPassage | null>({
    surface: 'selection',
    notify,
    save: () => {
      const passage = livePassage() ?? selection
      dictated.current = passage

      return passage
    },
    deliver: ({
      text,
      saved,
    }) => {
      if (saved) {
        addComment({
          quote: saved,
          text,
        })
      }
    },
  })
  useVoiceShortcut({
    voice,
    scope: root,
    hasPassage: () => Boolean(livePassage()),
  })
  const passage = selection ?? (voice.phase === 'idle' ? null : dictated.current)

  if (!passage) {
    return null
  }

  const actions = {
    comment,
    quote,
    voice,
    copy: copy && {
      ...copy,
      passage: passage.quote,
    },
  }

  if (!touch) {
    return <CommentPill ref={pill} {...actions} />
  }

  return viewport && <CommentDock host={viewport} passage={passage.quote} {...actions} />
}
