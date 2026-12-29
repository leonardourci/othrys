import { isTouch } from '#web-shared/screen.ts'
import { applyRuntimeStyle } from './runtime-style.ts'
import { cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type HTMLAttributes, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react'

export const HOVER_CLAIM = 'othrys-tooltip'
export const TOOLTIP_ANCHOR = '.tooltip-anchor, [data-tooltip-anchor]'
export const LINK_TOOLTIP_DELAY = 1500
export const REST_DELAY = 300
const GAP = 8
const CLOSE_DELAY_MS = 180

type AnchorProps = HTMLAttributes<HTMLElement> & { 'data-tooltip-anchor'?: true }

interface Placing {
  rect: DOMRect
  width: number
  height: number
}

const centered = ({
  rect,
  width,
}: Placing) => Math.max(
  GAP,
  Math.min(
    rect.left + rect.width / 2 - width / 2,
    innerWidth - width - GAP,
  ),
)

const spaceBelow = ({ rect }: { rect: DOMRect }) => Math.max(
  0,
  innerHeight - rect.bottom - GAP * 2,
)

function placeAbove({ ...placing }: Placing) {
  const {
    rect,
    height,
  } = placing
  const aboveSpace = Math.max(
    0,
    rect.top - GAP * 2,
  )
  const belowSpace = spaceBelow({ rect })
  const above = height <= aboveSpace || (height > belowSpace && aboveSpace >= belowSpace)
  const maxHeight = above ? aboveSpace : belowSpace

  return {
    left: centered(placing),
    top: above ? rect.top - Math.min(
      height,
      maxHeight,
    ) - GAP : rect.bottom + GAP,
    maxHeight,
  }
}

function placeUnder({
  box,
  ...placing
}: Placing & { box: DOMRect }) {
  const {
    rect,
    width,
    height,
  } = placing
  const belowSpace = spaceBelow({ rect })
  const left = box.left - GAP - width
  const right = box.right + GAP
  const sides = [
    ...left >= GAP ? [left] : [],
    ...right + width + GAP <= innerWidth ? [right] : [],
  ]
  const nearLeft = rect.left - box.left <= box.right - rect.right
  const beside = nearLeft ? sides[0] : sides.at(-1)

  if (height <= belowSpace || beside === undefined) {
    return {
      left: centered(placing),
      top: rect.bottom + GAP,
      maxHeight: belowSpace,
    }
  }

  return {
    left: beside,
    top: Math.max(
      GAP,
      Math.min(
        rect.top,
        innerHeight - height - GAP,
      ),
    ),
    maxHeight: innerHeight - GAP * 2,
  }
}

export function TooltipPanel({ children }: { children: ReactNode }) {
  return <span className="tooltip-panel flex min-w-60 flex-col gap-2.5 px-0.5 py-1 has-[>.shared-usage]:gap-0 has-[>.shared-usage]:p-0 [&_.usage-session-details]:px-3.25 [&_.usage-session-details]:pt-0 [&_.usage-session-details]:pb-3.25">{children}</span>
}

export function TooltipSection({
  children,
  className = '',
}: {
  children: ReactNode
  className?: string
}) {
  return <span className={`tooltip-section flex flex-col [:where(&)]:gap-1 ${className}`}>{children}</span>
}

export function Tooltip({
  content,
  anchorClassName = '',
  delay = 0,
  children,
  interactive = false,
  label,
  disabled = false,
  asChild = false,
  pressable = false,
  under,
}: {
  content: ReactNode
  anchorClassName?: string
  delay?: number
  children: ReactNode
  interactive?: boolean
  label?: string
  disabled?: boolean
  asChild?: boolean
  // With asChild, a press shows the words too, and they stay until a press elsewhere: for words a touch screen needs.
  pressable?: boolean
  under?: string
}) {
  const id = useId()
  const anchor = useRef<HTMLElement>(null)
  const anchorPlace = useRef<DOMRect>(null)
  const panel = useRef<HTMLSpanElement>(null)
  const dismissal = useRef<AbortController | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [
    requested,
    setVisible,
  ] = useState(false)
  const hasContent = content != null && content !== '' && typeof content !== 'boolean'
  const visible = requested && !disabled && hasContent

  const hide = () => {
    clearTimeout(timer.current)
    clearTimeout(closeTimer.current)
    dismissal.current?.abort()
    dismissal.current = null
    setVisible(false)
  }

  useEffect(
    () => {
      if (disabled || !hasContent) {
        hide()
      }
    },
    [
      disabled,
      hasContent,
    ],
  )

  const leave = () => {
    clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(
      hide,
      CLOSE_DELAY_MS,
    )
  }

  const hideWhenMoved = () => {
    const place = anchor.current?.getBoundingClientRect()

    if (place?.left !== anchorPlace.current?.left || place?.top !== anchorPlace.current?.top) {
      hide()
    }
  }

  const hideOnBlur = ({
    currentTarget,
    relatedTarget,
  }: FocusEvent<HTMLElement>) => {
    if (!currentTarget.contains(relatedTarget)) {
      hide()
    }
  }

  const hideOnEscape = ({ key }: KeyboardEvent<HTMLElement>) => {
    if (key === 'Escape') {
      hide()
    }
  }

  const show = ({ currentTarget }: { currentTarget: HTMLElement }) => {
    if (disabled || !hasContent || currentTarget.closest('[data-dragging]')) {
      return
    }

    anchor.current = currentTarget
    anchorPlace.current = currentTarget.getBoundingClientRect()

    if (!dismissal.current) {
      const controller = new AbortController()
      dismissal.current = controller

      const claimed = (event: Event) => {
        if (!(event instanceof CustomEvent) || event.detail.id === id) {
          return
        }

        const nested = event.detail.anchor instanceof Node
          && panel.current?.contains(event.detail.anchor)

        if (!nested) {
          hide()
        }
      }

      document.addEventListener(
        HOVER_CLAIM,
        claimed,
        { signal: controller.signal },
      )
      document.addEventListener(
        'scroll',
        hideWhenMoved,
        {
          capture: true,
          signal: controller.signal,
        },
      )
      window.addEventListener(
        'resize',
        hide,
        { signal: controller.signal },
      )

      if (pressable) {
        document.addEventListener(
          'pointerdown',
          ({ target }) => {
            const inside = target instanceof Node
              && (currentTarget.contains(target) || panel.current?.contains(target))

            if (!inside) {
              hide()
            }
          },
          { signal: controller.signal },
        )
      }
    }

    clearTimeout(closeTimer.current)
    document.dispatchEvent(new CustomEvent(
      HOVER_CLAIM,
      {
        detail: {
          id,
          anchor: currentTarget,
        },
      },
    ))
    clearTimeout(timer.current)
    timer.current = setTimeout(
      () => setVisible(true),
      delay,
    )
  }

  useEffect(
    () => () => {
      clearTimeout(timer.current)
      clearTimeout(closeTimer.current)
      dismissal.current?.abort()
      dismissal.current = null
    },
    [],
  )

  useLayoutEffect(
    () => {
      const element = panel.current

      if (!visible || !element) {
        return
      }

      const rect = anchor.current?.getBoundingClientRect()

      if (!rect) {
        return
      }

      element.showPopover()
      const box = under ? anchor.current?.closest(under)?.getBoundingClientRect() : undefined
      applyRuntimeStyle({
        element,
        values: (box && placeUnder({
          rect,
          box,
          width: element.offsetWidth,
          height: element.offsetHeight,
        })) ?? placeAbove({
          rect,
          width: element.offsetWidth,
          height: element.offsetHeight,
        }),
      })

      if (asChild) {
        return
      }

      const focused = document.activeElement

      if (!(focused instanceof HTMLElement) || !anchor.current?.contains(focused)) {
        return
      }

      const description = focused.getAttribute('aria-describedby')
      focused.setAttribute(
        'aria-describedby',
        [
          description,
          id,
        ].filter(Boolean).join(' '),
      )

      return () => {
        if (description) {
          focused.setAttribute(
            'aria-describedby',
            description,
          )
        } else {
          focused.removeAttribute('aria-describedby')
        }
      }
    },
    [
      visible,
      id,
      asChild,
      under,
    ],
  )

  const tooltip = (visible && (
    <span
      ref={panel}
      id={id}
      role={interactive ? 'dialog' : 'tooltip'}
      aria-label={label}
      popover="manual"
      className="tooltip pointer-events-auto fixed inset-auto m-0 max-w-floating-panel overflow-y-auto overscroll-contain rounded-md border-0 bg-ink px-2 py-1.25 text-meta leading-compact wrap-anywhere whitespace-normal text-surface opacity-100 transition-opacity duration-base ease-ui has-[.shared-usage]:w-84 has-[.shared-usage]:max-w-usage-tooltip has-[.shared-usage]:p-0 motion-reduce:transition-none starting:opacity-0 [&_mark]:rounded-xs [&_mark]:bg-gold/45 [&_mark]:px-px [&_mark]:py-0 [&_mark]:text-inherit [:where(&)_:is(strong,span)]:block"
      // eslint-disable-next-line no-restricted-syntax -- Keeps the tooltip open while the pointer is over it.
      onPointerEnter={() => clearTimeout(closeTimer.current)}
      onPointerLeave={leave}
    >{content}
    </span>
  ))

  if (asChild) {
    if (!isValidElement<AnchorProps>(children)) {
      throw new TypeError('Tooltip asChild requires one element.')
    }

    const child = children
    const description = [
      child.props['aria-describedby'],
      visible ? id : undefined,
    ].filter(Boolean).join(' ')

    return (
      <>{cloneElement(
        child,
        {
          'aria-describedby': description || undefined,
          'data-tooltip-anchor': hasContent || undefined,
          onPointerEnter: (event: PointerEvent<HTMLElement>) => {
            child.props.onPointerEnter?.(event)
            show(event)
          },
          onPointerLeave: (event: PointerEvent<HTMLElement>) => {
            child.props.onPointerLeave?.(event)
            const lifted = pressable && event.pointerType === 'touch'

            if (!lifted) {
              leave()
            }
          },
          onFocus: (event: FocusEvent<HTMLElement>) => {
            child.props.onFocus?.(event)
            const focusedByKeyboard = event.currentTarget === event.target
              && event.currentTarget.matches(':focus-visible')
            // Focus that comes back from a closed panel would leave the words standing where nothing hovers.
            const staysOpen = isTouch() && !pressable

            if (focusedByKeyboard && !staysOpen) {
              show(event)
            }
          },
          onBlur: (event: FocusEvent<HTMLElement>) => {
            child.props.onBlur?.(event)
            hideOnBlur(event)
          },
          onPointerDown: (event: PointerEvent<HTMLElement>) => {
            child.props.onPointerDown?.(event)

            if (pressable) {
              show(event)
            } else {
              hide()
            }
          },
          onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
            child.props.onKeyDown?.(event)
            hideOnEscape(event)
          },
        },
      )}{tooltip}
      </>
    )
  }

  return (
    <span
      className={`tooltip-anchor max-w-full min-w-0 [:where(&)]:inline-flex ${anchorClassName}`}
      data-tooltip-active={visible || undefined}
      aria-describedby={visible ? id : undefined}
      // eslint-disable-next-line no-restricted-syntax -- The shared hover tooltip; focus shows it too.
      onPointerEnter={show}
      onPointerLeave={leave}
      onFocus={show}
      onBlur={hideOnBlur}
      onPointerDown={event => {
        if (event.target instanceof Node && panel.current?.contains(event.target)) {
          return
        }

        hide()
      }}
      onKeyDown={hideOnEscape}
    >
      {children}
      {tooltip}
    </span>
  )
}
