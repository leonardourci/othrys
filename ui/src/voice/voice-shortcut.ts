import { useEffect, useRef, type RefObject } from 'react'
import type { Voice } from './voice-input.ts'
import { isVoiceBusy, isVoiceError } from './voice-input.ts'

type Control = {
  scope: RefObject<HTMLElement | null>
  enabled: boolean
  fallback: boolean
  selection: boolean
  voice: Voice
}

const controls = new Set<Control>()
const APPLE = /Mac|iPhone|iPad/.test(navigator.platform)

const canDiscard = ({ voice }: Control) =>
  voice.phase === 'recording' || voice.phase === 'model-missing' || voice.retryable || isVoiceBusy({ phase: voice.phase })

function targetFor({ active }: { active: Element | null }) {
  const all = [...controls].filter(control => control.enabled
    && !control.scope.current?.closest('[data-titan-workspace][data-active=false]'))
  const editing = active instanceof HTMLElement && active.isContentEditable
  const selected = window.getSelection()
  const passage = selected && !selected.isCollapsed
    ? all.find(control => control.selection && control.scope.current?.contains(selected.anchorNode)
      && control.scope.current.contains(selected.focusNode))
    : undefined

  return [...controls].find(control => control.voice.phase === 'recording')
    ?? passage
    ?? all.find(control => editing && !control.selection && control.scope.current?.contains(active))
    ?? all.find(control => control.fallback && control.scope.current?.closest('[data-titan-workspace]')?.getAttribute('data-active') === 'true')
}

// eslint-disable-next-line othrys/object-params -- Event listener signature.
function onKeyDown(event: KeyboardEvent) {
  if (event.isComposing) {
    return
  }

  if (event.key === 'Escape' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
    const active = [...controls].find(({ voice }) =>
      voice.phase === 'recording' || voice.phase === 'model-missing' || isVoiceBusy({ phase: voice.phase }))
    const working = active ?? [...controls].find(canDiscard)

    if (working) {
      event.preventDefault()
      event.stopPropagation()
      working.voice.discard()
    }

    return
  }

  const chord = event.code === 'KeyT' && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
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

export const VOICE_SHORTCUT_LABEL = APPLE ? '⌥T' : 'Alt+T'

export function useVoiceShortcut({
  voice,
  scope,
  enabled = true,
  fallback = false,
  selection = false,
}: {
  voice: Voice
  enabled?: boolean
  fallback?: boolean
  selection?: boolean
  scope: RefObject<HTMLElement | null>
}) {
  const control = useRef<Control>({
    scope,
    enabled,
    fallback,
    selection,
    voice,
  })
  control.current.selection = selection
  control.current.fallback = fallback
  control.current.enabled = enabled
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
