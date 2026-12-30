import type { ComponentProps, ReactNode, RefObject } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ChipButton } from './chip.tsx'
import { Button } from './controls.tsx'
import { Popover } from './popover.tsx'

const FieldButton = ({ ...props }: ComponentProps<typeof Button>) => <Button {...props} variant="surface" className="self-stretch rounded-card border-line px-3.5" />

export function FilterButton({
  label,
  text = 'Filter',
  icon = 'filter',
  active = 0,
  chip = false,
  chevron = false,
  button,
  className = '',
  children,
}: {
  label: string
  text?: string
  icon?: string
  active?: number
  chip?: boolean
  chevron?: boolean
  button?: RefObject<HTMLButtonElement | null>
  className?: string
  children({ close }: { close(): void }): ReactNode
}) {
  return (
    <Popover
      label={label}
      tooltip={false}
      as={chip ? ChipButton : FieldButton}
      triggerRef={button}
      className={`flex flex-none ${className}`}
      below
      align="end"
      chevronSize={chevron ? ICON_SIZE.inline : undefined}
      trigger={(
        <>
          <Icon name={icon} size={chip ? ICON_SIZE.badge : ICON_SIZE.inline} />
          <span>{text}</span>
          {!!active && <span className="hidden h-4.5 min-w-4.5 place-items-center rounded-full bg-gold-fill px-1 text-count font-bold text-gold-ink max-phone:grid">{active}</span>}
        </>
      )}
    >{children}
    </Popover>
  )
}
