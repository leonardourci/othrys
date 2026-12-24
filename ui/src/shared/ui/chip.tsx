import type { ComponentProps, ReactNode } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from './controls.tsx'
import { IconButton } from './icon-button.tsx'

// eslint-disable-next-line no-restricted-syntax -- The one home of this shape.
const SHAPE = 'relative inline-flex h-chip min-h-0 max-w-full min-w-0 items-center justify-start gap-1 rounded-full border px-2 py-0 text-meta leading-compact'
const LOOKS = {
  plain: 'border-line bg-raised text-ink',
  selected: 'border-gold-line bg-gold-wash text-ink',
  empty: 'border-dashed border-line bg-transparent text-muted',
}
// Reaches past the chip for a finger; ChipList leaves the room between its rows.
const TOUCH_CLASSES = 'touch:before:absolute touch:before:inset-x-0 touch:before:-inset-y-1.5'
const ROUND_TOUCH_CLASSES = 'touch:before:absolute touch:before:-inset-1.5'

interface ChipLook {
  look?: keyof typeof LOOKS
  icon?: string
}

function ChipContent({
  icon,
  children,
}: {
  icon?: string
  children?: ReactNode
}) {
  return (
    <>
      {icon && <Icon name={icon} size={ICON_SIZE.badge} />}
      {typeof children === 'string' ? <span className="truncate">{children}</span> : children}
    </>
  )
}

export function Chip({
  look = 'plain',
  icon,
  remove,
  className = '',
  children,
  ...props
}: ComponentProps<'span'> & ChipLook & {
  remove?: {
    label: string
    run(): void
  }
}) {
  return (
    <span {...props} className={`${SHAPE} ${LOOKS[look]} ${remove ? 'pr-0.5' : ''} ${className}`}>
      <ChipContent icon={icon}>{children}</ChipContent>
      {remove && (
        <IconButton
          size="chip"
          className={`relative ${ROUND_TOUCH_CLASSES}`}
          icon="close"
          iconSize={ICON_SIZE.badge}
          label={remove.label}
          onClick={remove.run}
        />
      )}
    </span>
  )
}

export function ChipButton({
  look = 'plain',
  icon,
  className = '',
  children,
  ...props
}: ComponentProps<typeof Button> & ChipLook) {
  return (
    <Button {...props} className={`${SHAPE} ${LOOKS[look]} ${TOUCH_CLASSES} ${className}`}>
      <ChipContent icon={icon}>{children}</ChipContent>
    </Button>
  )
}

export function ChipLink({
  look = 'plain',
  icon,
  className = '',
  children,
  ...props
}: ComponentProps<'a'> & ChipLook) {
  return (
    <a {...props} className={`${SHAPE} ${LOOKS[look]} ${TOUCH_CLASSES} no-underline hover:bg-hover ${className}`}>
      <ChipContent icon={icon}>{children}</ChipContent>
    </a>
  )
}

// The + that adds to a list of chips; its name is for screen readers and the tooltip.
export function AddChip({ ...props }: ComponentProps<typeof Button>) {
  return (
    <Button {...props} className={`relative size-chip min-h-0 flex-none rounded-full border-line bg-raised p-0 text-ink ${ROUND_TOUCH_CLASSES}`}>
      <Icon name="plus" size={ICON_SIZE.badge} />
    </Button>
  )
}

// The part of a chip that opens its menu, for a Popover inside a Chip.
export function ChipTrigger({ ...props }: ComponentProps<typeof Button>) {
  return <Button {...props} className={`relative h-full min-h-0 min-w-0 gap-1 border-0 p-0 text-meta ${TOUCH_CLASSES}`} />
}

export function ChipList({
  className = '',
  ...props
}: ComponentProps<'div'>) {
  return <div {...props} className={`flex flex-wrap items-center gap-1.5 touch:gap-y-3 ${className}`} />
}
