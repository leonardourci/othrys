import { useContext, type RefObject } from 'react'
import { ReadOnlyFields } from '#web-shared/ui/controls.tsx'
import { useVoiceInput } from '#web-voice/voice-input.ts'
import { useVoiceShortcut } from '#web-voice/voice-shortcut.ts'
import type { ComposerFieldHandle, DictationSpot } from './composer-field.tsx'

export function useFieldVoice({
  field,
  scope,
  fallback = false,
}: {
  field: RefObject<ComposerFieldHandle | null>
  scope: RefObject<HTMLElement | null>
  fallback?: boolean
}) {
  const readOnly = useContext(ReadOnlyFields)
  const voice = useVoiceInput<DictationSpot | null>({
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
      }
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
