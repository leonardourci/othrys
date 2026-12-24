import { useMemo, useSyncExternalStore } from 'react'

const PRESENTATION_KEY = 'othrys:task-presentation'
const CHAT_ONLY_CHANGED = 'othrys:task-chat-only-changed'

// eslint-disable-next-line othrys/object-params -- React owns the subscription callback signature.
const subscribeChatOnly = (changed: () => void) => {
  addEventListener(
    CHAT_ONLY_CHANGED,
    changed,
  )
  addEventListener(
    'storage',
    changed,
  )

  return () => {
    removeEventListener(
      CHAT_ONLY_CHANGED,
      changed,
    )
    removeEventListener(
      'storage',
      changed,
    )
  }
}

interface TaskPresentation {
  chatOnly?: boolean
}

function readPresentation() {
  try {
    return localStorage.getItem(PRESENTATION_KEY)
  } catch {
    return null
  }
}

function useTaskPresentation() {
  const snapshot = useSyncExternalStore(
    subscribeChatOnly,
    readPresentation,
  )
  const preferences = useMemo(
    (): TaskPresentation => {
      try {
        return JSON.parse(snapshot ?? '{}') ?? {}
      } catch {
        return {}
      }
    },
    [snapshot],
  )

  return {
    preferences,
    change: ({ patch }: { patch: Partial<TaskPresentation> }) => {
      try {
        localStorage.setItem(
          PRESENTATION_KEY,
          JSON.stringify({
            ...preferences,
            ...patch,
          }),
        )
      } catch { /* The current page remains usable when browser storage is blocked. */ }

      dispatchEvent(new Event(CHAT_ONLY_CHANGED))
    },
  }
}

export function useTaskChatOnly() {
  const {
    preferences,
    change,
  } = useTaskPresentation()
  const chatOnly = preferences.chatOnly === true

  return {
    chatOnly,
    toggleChatOnly: () => change({ patch: { chatOnly: !chatOnly } }),
  }
}
