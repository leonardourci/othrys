import { useContext, type RefObject } from 'react'
import { ReadOnlyFields } from '#web-shared/ui/controls.tsx'
import { useVoiceInput } from '#web-voice/voice-input.ts'
import { useVoiceShortcut } from '#web-voice/voice-shortcut.ts'
import type { ChatDrafts } from './chat-drafts.ts'
import type { ComposerFieldHandle, DictationSpot } from './composer-field.tsx'
import { useComposerSources } from './composer-sources.tsx'
import { placeDictation } from './draft.ts'

export function useFieldVoice({
  field,
  scope,
  drafts,
  read,
  change,
  fallback = false,
  surface,
}: {
  field: RefObject<ComposerFieldHandle | null>
  scope: RefObject<HTMLElement | null>
  drafts?: Pick<ChatDrafts, 'flush'>
  read(): string
  change({ text }: { text: string }): void
  fallback?: boolean
  surface: 'message' | 'comment'
}) {
  const readOnly = useContext(ReadOnlyFields)
  const { notify } = useComposerSources()
  const voice = useVoiceInput<DictationSpot | null>({
    surface,
    notify,
    save: () => {
      const spot = field.current?.caret() ?? null
      field.current?.input?.focus({ preventScroll: true })

      return spot
    },
    deliver: ({
      text,
      saved,
    }) => {
      const target = field.current

      if (target) {
        target.insertText({
          text,
          spot: saved ?? target.caret(),
        })

        return
      }

      const draft = read()
      const spot = saved?.text === draft ? saved : {
        start: draft.length,
        end: draft.length,
      }
      change(placeDictation({
        text: draft,
        spoken: text,
        from: spot.start,
        to: spot.end,
      }))
      drafts?.flush()
    },
  })
  useVoiceShortcut({
    enabled: !readOnly,
    fallback,
    voice,
    scope,
  })

  return voice
}
