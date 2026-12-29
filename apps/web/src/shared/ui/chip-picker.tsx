import { Fragment, type ComponentProps, type ReactNode } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { useLeave } from '#web-shared/use-leave.ts'
import { Chip, ChipButton, ChipTrigger } from './chip.tsx'
import { Button } from './controls.tsx'
import { Popover } from './popover.tsx'

const PANEL = '[&_.popover-panel]:w-max [&_.popover-panel]:min-w-45 [&_.popover-panel]:p-1.25'

export interface ChipOption {
  value: string
  label: string
  icon?: string
  mark?: ReactNode
  detail?: ReactNode
  // Consecutive options of one group sit under its heading.
  group?: string
}

export function ChipOptions({
  label,
  options,
  chosen,
  choose,
}: {
  label: string
  options: ChipOption[]
  chosen: string[]
  choose({ value }: { value: string }): void
}) {
  return (
    <div role="listbox" aria-label={label} className="flex min-w-0 flex-col">
      {options.map((
        option,
        index,
      ) => (
        <Fragment key={option.value}>
          {option.group && option.group !== options[index - 1]?.group && <div role="presentation" className="px-1.75 pt-2 pb-0.5 text-meta text-muted">{option.group}</div>}
          <Button
            variant="menu-choice"
            role="option"
            aria-label={option.label}
            aria-selected={chosen.includes(option.value)}
            className="enabled:hover:bg-hover aria-selected:bg-gold-wash"
            onClick={() => choose({ value: option.value })}
          >
            {option.icon && <Icon name={option.icon} size={ICON_SIZE.inline} />}
            {option.mark}
            <span>{option.label}</span>
            {option.detail}
          </Button>
        </Fragment>
      ))}
    </div>
  )
}

const EmptyChip = ({ ...props }: ComponentProps<typeof ChipButton>) => <ChipButton {...props} look="empty" />

function PanelClosed({ run }: { run(): void }) {
  useLeave({ run })

  return null
}

// A chip that shows its value and opens what changes it.
export function ChipPicker({
  label,
  icon,
  mark,
  text,
  detail,
  look = 'plain',
  remove,
  closed,
  children,
}: {
  label: string
  icon?: string
  mark?: ReactNode
  text: string
  detail?: ReactNode
  look?: 'plain' | 'empty'
  remove?(): void
  closed?(): void
  children({ close }: { close(): void }): ReactNode
}) {
  const name = label === text ? label : `${label}: ${text}`
  const trigger = (
    <>
      {icon && <Icon name={icon} size={ICON_SIZE.badge} />}
      {mark}
      <span className="truncate">{text}</span>
      {detail}
    </>
  )

  const panel = ({ close }: { close(): void }) => (
    <>
      {children({ close })}
      {closed && <PanelClosed run={closed} />}
    </>
  )

  if (!remove) {
    return (
      <Popover
        label={name}
        as={look === 'empty' ? EmptyChip : ChipButton}
        trigger={trigger}
        className={PANEL}
        below
      >{panel}
      </Popover>
    )
  }

  return (
    <Chip
      remove={{
        label: `Remove ${text}`,
        run: remove,
      }}
    >
      <Popover
        label={name}
        as={ChipTrigger}
        trigger={trigger}
        className={`flex self-stretch ${PANEL}`}
        below
      >{panel}
      </Popover>
    </Chip>
  )
}
