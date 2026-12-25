import { useEffect, useRef, type RefObject } from 'react'
import type { Voice } from './voice-input.ts'
import { isCapturing, isVoiceBusy, isVoiceError } from './voice-input.ts'
import { useCovered } from '#web-shared/covered.tsx'
import { matchesShortcut, shortcutLabel } from '#web-shared/shortcuts.ts'

type Control = {
  scope: RefObject<HTMLElement | null>
  enabled: boolean
  covered: boolean
  fallback: boolean
  hasPassage?: () => boolean
  voice: Voice
}

const controls = new Set<Control>()

const canDiscard = ({ voice }: Control) =>
  isCapturing({ phase: voice.phase }) || voice.phase === 'model-missing' || voice.retryable || isVoiceBusy({ phase: voice.phase })

function targetFor({ active }: { active: Element | null }) {
  const registered = [...controls]
  const recording = registered.find(control => isCapturing({ phase: control.voice.phase }))

  if (recording) {
    return recording
  }

  const available = registered.filter(({
    enabled,
    scope,
  }) =>
    enabled && scope.current && !scope.current.closest('[data-titan-workspace][data-active=false]'))
  const editing = active instanceof HTMLElement && active.isContentEditable

  return available.find(control => control.hasPassage?.())
    ?? available.find(control => editing && !control.hasPassage
      && control.scope.current?.contains(active))
    ?? available.find(control => control.fallback
      && control.scope.current?.closest('[data-titan-workspace][data-active=true]'))
}

// eslint-disable-next-line othrys/object-params -- Event listener signature.
function onKeyDown(event: KeyboardEvent) {
  if (event.isComposing) {
    return
  }

  if (event.key === 'Escape' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
    const shown = [...controls].filter(control => !control.covered)
    const active = shown.find(({ voice }) =>
      isCapturing({ phase: voice.phase }) || voice.phase === 'model-missing' || isVoiceBusy({ phase: voice.phase }))
    const working = active ?? shown.find(canDiscard)

    if (working) {
      event.preventDefault()
      event.stopPropagation()
      working.voice.discard()
    }

    return
  }

  const chord = matchesShortcut({
    id: 'voice',
    event,
  })
  const target = chord ? targetFor({ active: document.activeElement }) : undefined

  if (!target) {
    return
  }

  event.preventDefault()

  if (!event.repeat && !isVoiceBusy({ phase: target.voice.phase })) {
    if (isVoiceError({ phase: target.voice.phase })) {
      target.voice.discard()
    }

    target.voice.toggle()
  }
}

export const VOICE_SHORTCUT_LABEL = shortcutLabel({ id: 'voice' })

export function useVoiceShortcut({
  voice,
  scope,
  enabled: allowed = true,
  fallback = false,
  hasPassage,
}: {
  voice: Voice
  enabled?: boolean
  fallback?: boolean
  hasPassage?(): boolean
  scope: RefObject<HTMLElement | null>
}) {
  const covered = useCovered()
  const enabled = allowed && !covered
  const control = useRef<Control>({
    scope,
    enabled,
    covered,
    fallback,
    hasPassage,
    voice,
  })
  control.current.hasPassage = hasPassage
  control.current.fallback = fallback
  control.current.enabled = enabled
  control.current.covered = covered
  control.current.scope = scope
  control.current.voice = voice

  useEffect(
    () => {
      const registered = control.current

      if (!controls.size) {
        window.addEventListener(
          'keydown',
          onKeyDown,
          true,
        )
      }

      controls.add(registered)

      return () => {
        controls.delete(registered)

        if (!controls.size) {
          window.removeEventListener(
            'keydown',
            onKeyDown,
            true,
          )
        }
      }
    },
    [],
  )
}
