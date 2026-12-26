import { useMemo, useSyncExternalStore } from 'react'

const PRESENTATION_KEY = 'othrys:task-presentation'
const PRESENTATION_CHANGED = 'othrys:task-presentation-changed'

// eslint-disable-next-line othrys/object-params -- React owns the subscription callback signature.
const subscribePresentation = (changed: () => void) => {
  addEventListener(
    PRESENTATION_CHANGED,
    changed,
  )
  addEventListener(
    'storage',
    changed,
  )

  return () => {
    removeEventListener(
      PRESENTATION_CHANGED,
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
  cardWidth?: number
  summaryHeight?: number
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
    subscribePresentation,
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

      dispatchEvent(new Event(PRESENTATION_CHANGED))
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

export function useCardSize({ field }: { field: 'cardWidth' | 'summaryHeight' }) {
  const {
    preferences,
    change,
  } = useTaskPresentation()
  const saved: unknown = preferences[field]

  return {
    saved: typeof saved === 'number' ? saved : undefined,
    save: ({ value }: { value?: number }) => change({ patch: { [field]: value } }),
  }
}
