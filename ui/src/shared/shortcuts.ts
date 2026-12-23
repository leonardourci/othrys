import { useEffect } from 'react'

const APPLE_PLATFORM = /Mac|iPhone|iPad/.test(navigator.platform)

type Shortcut = {
  key: string
  modifier: 'command' | 'command-or-control' | 'option'
  // Shown instead of the key's letter.
  symbol?: string
}

const SHORTCUTS = {
  'hide-nav': {
    key: 's',
    modifier: 'command-or-control',
  },
  'focus-composer': {
    key: 'l',
    modifier: 'command',
  },
  'settings': {
    key: ',',
    modifier: 'command',
  },
  'voice': {
    key: 't',
    modifier: 'option',
  },
  'queue-message': {
    key: 'enter',
    modifier: 'command',
    symbol: '⏎',
  },
} satisfies Record<string, Shortcut>

type ShortcutId = keyof typeof SHORTCUTS

export function shortcutLabel({ id }: { id: ShortcutId }) {
  const shortcut = SHORTCUTS[id]
  const {
    key,
    modifier,
  } = shortcut
  const command = APPLE_PLATFORM ? '⌘' : 'Ctrl+'
  const option = APPLE_PLATFORM ? '⌥' : 'Alt+'

  const shown = 'symbol' in shortcut ? shortcut.symbol : key.toUpperCase()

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
  // Option changes event.key on Apple keyboards, so an Option shortcut matches the physical letter key.
  const pressed = modifier === 'option' ? event.code === `Key${key.toUpperCase()}` : event.key.toLowerCase() === key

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
