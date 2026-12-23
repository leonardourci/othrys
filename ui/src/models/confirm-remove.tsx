import { useEffect, useRef, useState } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'

export function ConfirmRemove({
  label,
  question,
  icon = 'close',
  disabled = false,
  then,
  remove,
}: {
  label: string
  question: string
  icon?: string
  disabled?: boolean
  // Where focus lands once the row is gone: the nearest element matching this selector.
  then: string
  remove(): void
}) {
  const [
    open,
    setOpen,
  ] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const keep = useRef<HTMLButtonElement>(null)

  useEffect(
    () => {
      if (open) {
        keep.current?.focus()
      }
    },
    [open],
  )

  const cancel = () => {
    setOpen(false); trigger.current?.focus()
  }

  return (
    <div
      className="dispatch-remove-slot relative flex justify-end has-[>.dispatch-confirm[data-open]]:[&>.dispatch-remove]:opacity-0 has-[>.dispatch-confirm[data-open]]:[&>.dispatch-remove]:transition-none"
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation(); cancel()
        }
      }}
    >
      <Button
        ref={trigger}
        className="dispatch-remove min-h-6 gap-1 text-meta text-muted transition-dispatch-trigger motion-reduce:transition-none"
        aria-label={label}
        title={label}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(true)}
      ><Icon name={icon} size={ICON_SIZE.inline} />
      </Button>
      <div
        className="dispatch-confirm invisible absolute top-1/2 right-0 z-2 flex -translate-y-1/2 items-center gap-1.5 bg-surface py-0.5 pr-0 pl-2.5 text-meta whitespace-nowrap shadow-dispatch clip-dispatch-closed transition-dispatch-closed data-open:visible data-open:clip-dispatch-open data-open:transition-dispatch-open motion-reduce:transition-none motion-reduce:data-open:transition-none [&_.button]:min-h-6.5 [&_.button]:px-2.5 [&_.button]:py-0.5 [&_.button]:text-meta"
        role="group"
        aria-label={label}
        data-open={open || undefined}
        aria-hidden={!open}
      >
        <span>{question}</span>
        <Button ref={keep} onClick={cancel}>Cancel</Button>
        <Button
          variant="primary"
          onClick={() => {
            setOpen(false)
            trigger.current?.closest(`:has(${then})`)?.querySelector<HTMLElement>(then)
              ?.focus()
            remove()
          }}
        >Remove
        </Button>
      </div>
    </div>
  )
}
