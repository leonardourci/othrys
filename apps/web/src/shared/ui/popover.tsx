import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { createPortal } from 'react-dom'
import { useAnchoredPanel } from './use-anchored-panel.ts'
import { DisclosureChevron } from './disclosure-chevron.tsx'
import { FloatingPanel } from './floating-panel.tsx'
import { modalHost } from './modal-host.ts'
import { useId, useLayoutEffect, useRef, type ComponentProps, type ComponentType, type ReactNode, type RefObject } from 'react'
import { Button } from './controls.tsx'

export function Popover({
  label,
  tooltip = true,
  as: Trigger = Button,
  trigger,
  chevronSize,
  children,
  className = '',
  triggerRef,
  below = false,
  align,
  inline = false,
  disabled = false,
  invalid = false,
  describedBy,
  defaultOpen = false,
}: {
  label: string
  tooltip?: boolean
  as?: ComponentType<ComponentProps<typeof Button>>
  trigger?: ReactNode
  chevronSize?: number
  children({ close }: { close(): void }): ReactNode
  className?: string
  triggerRef?: RefObject<HTMLButtonElement | null>
  // Opens under the trigger, for a trigger near the top of the page.
  below?: boolean
  align?: 'start' | 'end'
  inline?: boolean
  disabled?: boolean
  invalid?: boolean
  describedBy?: string
  defaultOpen?: boolean
}) {
  const [
    open,
    toggleOpen,
    closeOpen,
  ] = useDisclosure({ initial: defaultOpen })
  const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()

  const close = () => {
    closeOpen(); button.current?.focus()
  }

  useAnchoredPanel({
    anchor: button,
    panel,
    open,
    below,
    align,
  })

  useLayoutEffect(
    () => {
      const element = panel.current

      if (!open || !element) {
        return
      }

      const controls = element.querySelectorAll<HTMLElement>('summary, button:not(:disabled), input:not(:disabled)')

      for (const control of controls) {
        control.focus()

        if (document.activeElement === control) {
          break
        }
      }

      if (!element.contains(document.activeElement)) {
        element.focus()
      }

      const outside = (event: PointerEvent) => {
        const target = event.target as Node

        if (!root.current?.contains(target) && !panel.current?.contains(target)) {
          closeOpen()
        }
      }

      document.addEventListener(
        'pointerdown',
        outside,
      )

      return () => {
        document.removeEventListener(
          'pointerdown',
          outside,
        )
      }
    },
    [
      open,
      below,
    ],
  )

  const Root = inline ? 'span' : 'div'
  const content = open ? (
    <FloatingPanel
      ref={panel}
      id={id}
      className="popover-panel max-h-popover-height w-floating-panel rounded-card p-3.5"
      popover="manual"
      role="dialog"
      tabIndex={-1}
      aria-label={label}
    >{children({ close })}
    </FloatingPanel>
  ) : null

  return (
    <Root
      className={`popover relative min-w-0 ${className}`}
      ref={root}
      onBlur={({
        relatedTarget,
        currentTarget,
      }) => {
        const inside = relatedTarget && (currentTarget.contains(relatedTarget)
          || panel.current?.contains(relatedTarget))

        if (relatedTarget && !inside) {
          closeOpen()
        }
      }}
      // eslint-disable-next-line othrys/object-params -- React owns this keyboard-event signature.
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault(); event.stopPropagation(); close()
        }
      }}
    >
      <Trigger
        // eslint-disable-next-line othrys/object-params -- React ref callback.
        ref={element => {
          button.current = element

          if (triggerRef) {
            triggerRef.current = element
          }
        }}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        disabled={disabled}
        title={tooltip ? label : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => toggleOpen()}
      >
        {trigger}
        {chevronSize !== undefined && <DisclosureChevron expanded={open} size={chevronSize} />}
      </Trigger>
      {content && (inline ? createPortal(
        content,
        modalHost({ from: root.current }),
      ) : content)}
    </Root>
  )
}
