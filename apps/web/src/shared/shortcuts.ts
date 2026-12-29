import { useEffect } from 'react'

const APPLE_PLATFORM = /Mac|iPhone|iPad/.test(navigator.platform)

type Shortcut = {
  key: string
  modifier: 'command' | 'command-or-control' | 'option'
  label?: string
}

const SHORTCUTS = {
  'hide-nav': {
    key: 's',
    modifier: 'command-or-control',
  },
  // KEEP: A drawing has its own listener for these keys, in apps/server/drawings/frame.ts.
  'focus-composer': {
    key: 'l',
    modifier: 'command',
  },
  'settings': {
    key: ',',
    modifier: 'command',
  },
  'save-settings': {
    key: 's',
    modifier: 'command-or-control',
  },
  'schedules': {
    key: 'k',
    modifier: 'option',
  },
  'voice': {
    key: 't',
    modifier: 'option',
  },
  // KEEP: A drawing has its own listener for these keys, in apps/server/drawings/frame.ts.
  'drawing-comment': {
    key: 'c',
    modifier: 'option',
  },
  'other-send': {
    key: 'enter',
    modifier: 'command',
    label: '⏎',
  },
} satisfies Record<string, Shortcut>

export const UNDO_LABEL = APPLE_PLATFORM ? '⌘Z' : 'Ctrl+Z'
export const REDO_LABEL = APPLE_PLATFORM ? '⌘⇧Z' : 'Ctrl+Shift+Z'

type ShortcutId = keyof typeof SHORTCUTS

export function shortcutLabel({ id }: { id: ShortcutId }) {
  const shortcut = SHORTCUTS[id]
  const {
    key,
    modifier,
  } = shortcut
  const command = APPLE_PLATFORM ? '⌘' : 'Ctrl+'
  const option = APPLE_PLATFORM ? '⌥' : 'Alt+'

  const shown = 'label' in shortcut ? shortcut.label : key.toUpperCase()

  return `${modifier === 'option' ? option : command}${shown}`
}

function modifierHeld({
  modifier,
  event,
}: {
  modifier: Shortcut['modifier']
  event: KeyboardEvent
}) {
  if (modifier === 'option') {
    return event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
  }

  const appleCommand = event.metaKey && !event.ctrlKey
  const controlCommand = event.ctrlKey && !event.metaKey
  const platformCommand = APPLE_PLATFORM ? appleCommand : controlCommand
  const eitherCommand = event.metaKey || event.ctrlKey
  const commandHeld = modifier === 'command' ? platformCommand : eitherCommand

  return commandHeld && !event.shiftKey && !event.altKey
}

export function matchesShortcut({
  id,
  event,
}: {
  id: ShortcutId
  event: KeyboardEvent
}) {
  const {
    key,
    modifier,
  } = SHORTCUTS[id]
  const physicalLetterPressed = event.code === `Key${key.toUpperCase()}`
  const pressed = modifier === 'option' ? physicalLetterPressed : event.key.toLowerCase() === key

  return pressed && modifierHeld({
    modifier,
    event,
  })
}

export function useShortcut({
  id,
  enabled,
  run,
}: {
  id: ShortcutId
  enabled: boolean
  run(): void
}) {
  useEffect(() => {
    if (!enabled) {
      return
    }

    const press = (event: KeyboardEvent) => {
      if (!matchesShortcut({
        id,
        event,
      })) {
        return
      }

      event.preventDefault()

      if (!event.repeat) {
        run()
      }
    }

    window.addEventListener(
      'keydown',
      press,
    )

    return () => window.removeEventListener(
      'keydown',
      press,
    )
  })
}
