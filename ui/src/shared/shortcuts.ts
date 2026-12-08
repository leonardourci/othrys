const APPLE_PLATFORM = /Mac|iPhone|iPad/.test(navigator.platform)

// `anyCommandKey` accepts Command and Control on every platform; the others take only the platform's own.
const SHORTCUTS = {
  'hide-nav': {
    key: 's',
    anyCommandKey: true,
  },
  'focus-composer': {
    key: 'l',
    anyCommandKey: false,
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
    anyCommandKey,
  } = SHORTCUTS[id]
  const appleCommand = event.metaKey && !event.ctrlKey
  const controlCommand = event.ctrlKey && !event.metaKey
  const platformCommand = APPLE_PLATFORM ? appleCommand : controlCommand
  const eitherCommand = event.metaKey || event.ctrlKey
  const commandHeld = anyCommandKey ? eitherCommand : platformCommand
  const otherModifier = event.shiftKey || event.altKey

  return commandHeld && !otherModifier && event.key.toLowerCase() === key
}
