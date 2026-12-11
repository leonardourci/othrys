import { useEffect, useRef, type RefObject } from 'react'
import type { Voice } from './voice-input.ts'
import { isVoiceBusy, isVoiceError } from './voice-input.ts'

type Control = {
  // The part of the page whose focus makes this the control Option+T or Alt+T drives; none for the selection toolbar.
  scope: RefObject<HTMLElement | null> | null
  enabled: boolean
  voice: Voice
}

const controls = new Set<Control>()
const APPLE = /Mac|iPhone|iPad/.test(navigator.platform)

const inUse = ({ voice }: Control) => voice.phase === 'recording' || isVoiceBusy({ phase: voice.phase })

// A recording in progress wins, then the draft that has focus, then a selection toolbar waiting on its mic.
function targetFor({ active }: { active: Element | null }) {
  const all = [...controls].filter(control => control.enabled)

  return all.find(control => control.voice.phase === 'recording')
    ?? all.find(control => control.scope?.current?.contains(active))
    ?? all.find(control => control.scope === null)
}

// eslint-disable-next-line othrys/object-params -- the DOM calls listeners with the event.
function onKeyDown(event: KeyboardEvent) {
  if (event.isComposing) {
    return
  }

  if (event.key === 'Escape' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
    const working = [...controls].find(control => inUse(control))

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

// Registers a mic so the shortcut and Escape reach it. `scope` is the element whose focus selects it.
export function useVoiceShortcut({
  voice,
  scope,
  enabled = true,
}: {
  voice: Voice
  enabled?: boolean
  scope: RefObject<HTMLElement | null> | null
}) {
  const control = useRef<Control>({
    scope,
    enabled,
    voice,
  })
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
