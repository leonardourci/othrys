import type { RefObject } from 'react'
import { useVoiceInput } from '#web-voice/voice-input.ts'
import { useVoiceShortcut } from '#web-voice/voice-shortcut.ts'
import type { ComposerFieldHandle, DictationSpot } from './composer-field.tsx'

export function useFieldVoice({
  field,
  scope,
}: {
  field: RefObject<ComposerFieldHandle | null>
  scope: RefObject<HTMLElement | null>
}) {
  const voice = useVoiceInput<DictationSpot | null>({
    save: () => field.current?.caret() ?? null,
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
    voice,
    scope,
  })

  return voice
}
