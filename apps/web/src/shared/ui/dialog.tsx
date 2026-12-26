import { ICON_SIZE } from '#web-shared/icons.tsx'
import { OverlaySurface } from './overlay-surface.tsx'
import { useCovered } from '#web-shared/covered.tsx'
import { useLayoutEffect, useId, useRef, useState, type ComponentProps, type ReactNode, type CSSProperties, type MouseEvent } from 'react'
import { motion } from 'motion/react'

import { IconButton } from './icon-button.tsx'
import { NewerVersionNotice } from './newer-version-notice.tsx'

const AnimatedOverlaySurface = motion.create(OverlaySurface)

function dialogControls({ element }: { element: HTMLDialogElement }) {
  return [...element.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), [contenteditable=plaintext-only], select:not(:disabled), [tabindex]:not([tabindex="-1"])')]
    .filter(control => control.tabIndex >= 0 && control.getClientRects().length > 0 && !control.closest('[hidden], [inert]'))
}

export function Dialog({ ...props }: ComponentProps<typeof OpenDialog>) {
  return useCovered() ? null : <OpenDialog {...props} />
}

function OpenDialog({
  title,
  className = '',
  presentation = 'modal',
  divider = true,
  lead,
  actions,
  layoutId,
  style,
  opener,
  close,
  children,
}: {
  title: ReactNode
  className?: string
  presentation?: 'modal' | 'popover'
  layoutId?: string
  style?: CSSProperties
  opener?: HTMLElement
  divider?: boolean
  lead?: ReactNode
  // Buttons for the dialog's subject, shown before Close.
  actions?: ReactNode
  close(): void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const heading = useId()
  const popover = presentation === 'popover'
  const surfaceClass = popover ? `relative ${className}` : className
  const [
    animating,
    setAnimating,
  ] = useState(false)
  // A text selection dragged out of the panel ends on the backdrop; only a press there closes.
  const pressed = useRef<EventTarget | null>(null)
  useLayoutEffect(
    () => {
      const element = dialog.current

      if (!element) {
        return
      }

      const surface = layer.current
      const previousFocus = opener ?? document.activeElement

      const keepFocus = (event: FocusEvent) => {
        if (surface?.matches(':popover-open') && event.target instanceof Node && !element.contains(event.target)) {
          dialogControls({ element })[0]?.focus({ preventScroll: true })
        }
      }

      if (popover) {
        surface?.showPopover()
        dialogControls({ element })[0]?.focus({ preventScroll: true })
        document.addEventListener(
          'focusin',
          keepFocus,
          true,
        )
      } else {
        if (element.open) {
          element.close()
        }

        element.showModal()
      }

      return () => {
        document.removeEventListener(
          'focusin',
          keepFocus,
          true,
        )

        if (popover) {
          surface?.hidePopover()

          if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
            previousFocus.focus({ preventScroll: true })
          }
        } else {
          element.close()
        }
      }
    },
    [
      opener,
      popover,
    ],
  )

  const backdropPressed = ({ target }: MouseEvent<HTMLElement>) => {
    pressed.current = target
  }

  const backdropClicked = ({
    target,
    currentTarget,
  }: MouseEvent<HTMLElement>) => {
    if (target === currentTarget && pressed.current === currentTarget) {
      close()
    }
  }

  const content = (
    <AnimatedOverlaySurface
      layoutScroll
      data-framer-portal-id={heading}
      open={popover || !!layoutId}
      layoutId={layoutId}
      // Settled dialogs follow pointer sizing directly; shared entry and exit keep measuring.
      layoutDependency={animating ? undefined : layoutId}
      onLayoutAnimationStart={() => setAnimating(true)}
      onLayoutAnimationComplete={() => setAnimating(false)}
      initial={false}
      exit={{ opacity: 0 }}
      // eslint-disable-next-line no-restricted-syntax
      style={style}
      ref={dialog}
      aria-labelledby={heading}
      aria-modal={popover || undefined}
      className={surfaceClass}
      // eslint-disable-next-line othrys/object-params -- React owns the dialog event signature.
      onKeyDown={e => {
        if (e.key === 'Tab') {
          const controls = dialogControls({ element: e.currentTarget })
          const first = controls[0]
          const last = controls.at(-1)
          const boundary = e.shiftKey ? first : last
          const destination = e.shiftKey ? last : first

          if (document.activeElement === boundary && destination) {
            e.preventDefault()
            destination.focus()
          }
        }

        if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          e.preventDefault(); e.stopPropagation(); close()
        }
      }}
      // eslint-disable-next-line othrys/object-params -- React owns the dialog event signature.
      onCancel={e => {
        e.preventDefault(); close()
      }}
      onMouseDown={popover ? undefined : backdropPressed}
      onClick={popover ? undefined : backdropClicked}
    >
      <header className={`dialog-head flex items-start gap-2 px-4 pt-3.5 [&>h2]:min-w-0 [&>h2]:flex-1 [&>h2]:font-brand ${divider ? 'border-b border-line pb-2.5' : ''}`}>
        {lead}
        <h2 id={heading}>{title}</h2>
        {actions}
        <IconButton
          size="small"
          icon="close"
          iconSize={ICON_SIZE.inline}
          label="Close"
          onClick={close}
        />
      </header>
      {children}
      {/* The page's own notice cannot be pressed while a dialog is open. */}
      <NewerVersionNotice />
    </AnimatedOverlaySurface>
  )

  if (popover) {
    return (
      <div
        ref={layer}
        popover="manual"
        className="fixed inset-0 m-0 h-dvh w-screen max-w-none items-center justify-center overflow-hidden border-0 bg-shadow p-0 open:flex"
        onMouseDown={backdropPressed}
        onClick={backdropClicked}
      >{content}
      </div>
    )
  }

  return content
}
