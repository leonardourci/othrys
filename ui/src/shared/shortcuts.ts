const APPLE_PLATFORM = /Mac|iPhone|iPad/.test(navigator.platform)

const SHORTCUTS = {
  'hide-nav': {
    key: 's',
    acceptCommandOrControl: true,
  },
  'focus-composer': {
    key: 'l',
    acceptCommandOrControl: false,
  },
}

type ShortcutId = keyof typeof SHORTCUTS

export function shortcutLabel({ id }: { id: ShortcutId }) {
  const command = APPLE_PLATFORM ? '⌘' : 'Ctrl+'

  return `${command}${SHORTCUTS[id].key.toUpperCase()}`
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
