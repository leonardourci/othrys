const APPLE_PLATFORM = /Mac|iPhone|iPad/.test(navigator.platform)

type ShortcutId = 'hide-nav' | 'focus-composer' | 'queue-message'

const SHORTCUTS: Record<ShortcutId, {
  key: string
  acceptCommandOrControl: boolean
  // Shown instead of the key's letter.
  symbol?: string
}> = {
  'hide-nav': {
    key: 's',
    acceptCommandOrControl: true,
  },
  'focus-composer': {
    key: 'l',
    acceptCommandOrControl: false,
  },
  'queue-message': {
    key: 'enter',
    acceptCommandOrControl: false,
    symbol: '⏎',
  },
}

export function shortcutLabel({ id }: { id: ShortcutId }) {
  const command = APPLE_PLATFORM ? '⌘' : 'Ctrl+'

  const {
    key,
    symbol,
  } = SHORTCUTS[id]

  return `${command}${symbol ?? key.toUpperCase()}`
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
    acceptCommandOrControl,
  } = SHORTCUTS[id]
  const appleCommand = event.metaKey && !event.ctrlKey
  const controlCommand = event.ctrlKey && !event.metaKey
  const platformCommand = APPLE_PLATFORM ? appleCommand : controlCommand
  const eitherCommand = event.metaKey || event.ctrlKey
  const commandHeld = acceptCommandOrControl ? eitherCommand : platformCommand
  const otherModifier = event.shiftKey || event.altKey

  return commandHeld && !otherModifier && event.key.toLowerCase() === key
}
