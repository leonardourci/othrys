import { useEffectEvent, useLayoutEffect, type RefObject } from 'react'

interface OutsideDismissal {
  surface: RefObject<HTMLElement | null>
  containsOpener?({
    target,
    button,
  }: {
    target: Node
    button?: number
  }): boolean
  close(): void
  escape?(): void
  trackFocus?: boolean
  consumePointer?: boolean
}

export function listenOutsideDismissal({
  surface,
  containsOpener = () => false,
  close,
  escape,
  trackFocus = true,
  consumePointer = false,
  signal,
}: OutsideDismissal & { signal: AbortSignal }) {
  const outside = ({
    target,
    button,
  }: {
    target: EventTarget | null
    button?: number
  }) =>
    target instanceof Node && !surface.current?.contains(target) && !containsOpener({
      target,
      button,
    })

  let pressedOutside = false
  let releasedOutside = false

  const pointerDown = (event: PointerEvent) => {
    pressedOutside = outside(event)
    releasedOutside = false

    if (!pressedOutside) {
      return
    }

    if (consumePointer) {
      event.stopPropagation()
    } else {
      close()
    }
  }

  document.addEventListener(
    'pointerdown',
    pointerDown,
    {
      signal,
      capture: consumePointer,
    },
  )

  if (consumePointer) {
    document.addEventListener(
      'mousedown',
      event => {
        if (pressedOutside) {
          event.preventDefault()
          event.stopPropagation()
        }
      },
      {
        signal,
        capture: true,
      },
    )
    document.addEventListener(
      'pointerup',
      event => {
        releasedOutside = outside(event)
      },
      {
        signal,
        capture: true,
      },
    )

    const consume = (event: MouseEvent) => {
      const completedOutside = releasedOutside || event.type === 'contextmenu'

      if (pressedOutside && completedOutside && outside(event)) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }

      pressedOutside = false
      releasedOutside = false
    }

    for (const event of [
      'click',
      'auxclick',
      'contextmenu',
    ] as const) {
      document.addEventListener(
        event,
        consume,
        {
          signal,
          capture: true,
        },
      )
    }

    document.addEventListener(
      'pointercancel',
      () => {
        pressedOutside = false
        releasedOutside = false
      },
      { signal },
    )
  }

  if (trackFocus) {
    document.addEventListener(
      'focusin',
      event => {
        if (outside(event)) {
          close()
        }
      },
      { signal },
    )
  }

  if (escape) {
    document.addEventListener(
      'keydown',
      event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          escape()
        }
      },
      { signal },
    )
  }
}

export function useOutsideDismissal({
  enabled = true,
  surface,
  containsOpener,
  close,
  escape,
  trackFocus = true,
  consumePointer = false,
}: OutsideDismissal & { enabled?: boolean }) {
  const checkOpener = useEffectEvent(({
    target,
    button,
  }: {
    target: Node
    button?: number
  }) =>
    containsOpener?.({
      target,
      button,
    }) ?? false)
  const dismiss = useEffectEvent(close)
  const escapeFromSurface = useEffectEvent(() => escape?.())
  const hasEscape = escape !== undefined
  useLayoutEffect(
    () => {
      if (!enabled) {
        return
      }

      const controller = new AbortController()
      const escapeHandler = hasEscape ? escapeFromSurface : undefined
      listenOutsideDismissal({
        surface,
        containsOpener: checkOpener,
        close: dismiss,
        escape: escapeHandler,
        trackFocus,
        consumePointer,
        signal: controller.signal,
      })

      return () => controller.abort()
    },
    [
      enabled,
      surface,
      trackFocus,
      consumePointer,
      hasEscape,
    ],
  )
}
