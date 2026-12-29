import { useRef, type MouseEvent } from 'react'

// KEEP: A text selection dragged out of the panel ends on the backdrop; only a press there closes.
export function useBackdropPress({ close }: { close(): void }) {
  const pressed = useRef<EventTarget | null>(null)

  return {
    onMouseDown: ({ target }: MouseEvent<HTMLElement>) => {
      pressed.current = target
    },
    onClick: ({
      target,
      currentTarget,
    }: MouseEvent<HTMLElement>) => {
      if (target === currentTarget && pressed.current === currentTarget) {
        close()
      }
    },
  }
}
