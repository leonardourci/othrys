import { applyRuntimeStyle } from './runtime-style.ts'
import { cloneElement, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefCallback, type HTMLAttributes, type FocusEvent, type KeyboardEvent, type EventHandler, type SyntheticEvent } from 'react'

export const HOVER_CLAIM = 'othrys-tooltip'
export const LINK_TOOLTIP_DELAY = 1500
const GAP = 8
const CLOSE_DELAY_MS = 180

function followEvent<Event extends SyntheticEvent>({
  first,
  next,
}: {
  first?: EventHandler<Event>
  next: EventHandler<Event>
}): EventHandler<Event> {
  // eslint-disable-next-line othrys/object-params
  return event => {
    first?.(event)
    next(event)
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
}: {
  content: ReactNode
  anchorClassName?: string
  delay?: number
  children: ReactNode
  interactive?: boolean
  label?: string
  disabled?: boolean
  asChild?: boolean
}) {
  const id = useId()
  const anchor = useRef<HTMLElement>(null)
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

  const child = isValidElement<HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> }>(children)
    ? children : undefined
  const childRef = child?.props.ref

  const attach = useCallback<RefCallback<HTMLElement>>(
    // eslint-disable-next-line othrys/object-params
    element => {
      anchor.current = element

      if (typeof childRef === 'function') {
        const cleanup = childRef(element)

        return () => {
          anchor.current = null

          if (cleanup) {
            cleanup()
          } else {
            childRef(null)
          }
        }
      }

      if (childRef) {
        childRef.current = element
      }

      return () => {
        anchor.current = null

        if (childRef) {
          childRef.current = null
        }
      }
    },
    [childRef],
  )

  const hide = () => {
    clearTimeout(timer.current)
    clearTimeout(closeTimer.current)
    dismissal.current?.abort()
    dismissal.current = null
    setVisible(false)
  }

  // Disabling drops a tooltip already showing or waiting on its delay, so it needs a new hover or focus to return.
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

  const hideOnScroll = (event: Event) => {
    if (!(event.target instanceof Node) || !panel.current?.contains(event.target)) {
      hide()
    }
  }

  const show = () => {
    if (disabled || !hasContent || anchor.current?.closest('[data-dragging]')) {
      return
    }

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
        hideOnScroll,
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
    }

    clearTimeout(closeTimer.current)
    document.dispatchEvent(new CustomEvent(
      HOVER_CLAIM,
      {
        detail: {
          id,
          anchor: anchor.current,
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
      applyRuntimeStyle({
        element,
        values: {
          left: Math.max(
            GAP,
            Math.min(
              rect.left + rect.width / 2 - element.offsetWidth / 2,
              innerWidth - element.offsetWidth - GAP,
            ),
          ),
        },
      })
      const aboveSpace = Math.max(
        0,
        rect.top - GAP * 2,
      )
      const belowSpace = Math.max(
        0,
        innerHeight - rect.bottom - GAP * 2,
      )
      const fitsAbove = element.offsetHeight <= aboveSpace
      const fitsBelow = element.offsetHeight <= belowSpace
      const above = fitsAbove || (!fitsBelow && aboveSpace >= belowSpace)
      const available = above ? aboveSpace : belowSpace
      applyRuntimeStyle({
        element,
        values: {
          maxHeight: available,
        },
      })
      applyRuntimeStyle({
        element,
        values: {
          top: above ? rect.top - element.offsetHeight - GAP : rect.bottom + GAP,
        },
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
    ],
  )

  const tooltip = (visible && (
    <span
      ref={panel}
      id={id}
      role={interactive ? 'dialog' : 'tooltip'}
      aria-label={label}
      popover="manual"
      className="tooltip pointer-events-auto fixed inset-auto m-0 max-w-floating-panel overflow-y-auto overscroll-contain rounded-md border-0 bg-ink px-2 py-1.25 text-meta leading-question wrap-anywhere text-surface opacity-100 transition-opacity duration-base ease-ui has-[.shared-usage]:w-84 has-[.shared-usage]:max-w-usage-tooltip has-[.shared-usage]:p-0 motion-reduce:transition-none starting:opacity-0 [&_mark]:rounded-xs [&_mark]:bg-gold/45 [&_mark]:px-px [&_mark]:py-0 [&_mark]:text-inherit [:where(&)_:is(strong,span)]:block"
      onPointerEnter={() => clearTimeout(closeTimer.current)}
      onPointerLeave={leave}
    >{content}
    </span>
  ))

  if (asChild) {
    if (!child) {
      throw new TypeError('Tooltip asChild requires one element.')
    }

    const blur = ({
      currentTarget,
      relatedTarget,
    }: FocusEvent<HTMLElement>) => {
      if (!currentTarget.contains(relatedTarget)) {
        hide()
      }
    }

    const focus = ({
      currentTarget,
      target,
    }: FocusEvent<HTMLElement>) => {
      if (currentTarget === target) {
        show()
      }
    }

    const keydown = ({ key }: KeyboardEvent<HTMLElement>) => {
      if (key === 'Escape') {
        hide()
      }
    }

    const description = [
      child.props['aria-describedby'],
      visible ? id : undefined,
    ].filter(Boolean).join(' ')

    return (
      <>{cloneElement(
        child,
        {
          ref: attach,
          'aria-describedby': description || undefined,
          onPointerEnter: followEvent({
            first: child.props.onPointerEnter,
            next: show,
          }),
          onPointerLeave: followEvent({
            first: child.props.onPointerLeave,
            next: leave,
          }),
          onFocus: followEvent({
            first: child.props.onFocus,
            next: focus,
          }),
          onBlur: followEvent({
            first: child.props.onBlur,
            next: blur,
          }),
          onPointerDown: followEvent({
            first: child.props.onPointerDown,
            next: hide,
          }),
          onKeyDown: followEvent({
            first: child.props.onKeyDown,
            next: keydown,
          }),
        },
      )}{tooltip}
      </>
    )
  }

  return (
    <span
      ref={anchor}
      className={`tooltip-anchor max-w-full min-w-0 [:where(&)]:inline-flex ${anchorClassName}`}
      data-tooltip-active={visible || undefined}
      aria-describedby={visible ? id : undefined}
      onPointerEnter={show}
      onPointerLeave={leave}
      onFocus={show}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          hide()
        }
      }}
      onPointerDown={event => {
        if (event.target instanceof Node && panel.current?.contains(event.target)) {
          return
        }

        hide()
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          hide()
        }
      }}
    >
      {children}
      {tooltip}
    </span>
  )
}
