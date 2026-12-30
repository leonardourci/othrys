import { useRef } from 'react'
import { useBusy } from './controls.tsx'
import { Tooltip } from './tooltip.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { ChipButton } from './chip.tsx'

export interface SegmentedOption {
  value: string
  label: string
  icon?: string
  hint?: string
  blocked?: string
}

const STEPS: Record<string, number> = {
  ArrowLeft: -1,
  ArrowUp: -1,
  ArrowRight: 1,
  ArrowDown: 1,
}

export function Segmented({
  label,
  value,
  options,
  iconsOnPhone = false,
  chips = false,
  onChange,
}: {
  label: string
  value: string
  options: SegmentedOption[]
  iconsOnPhone?: boolean
  chips?: boolean
  onChange({ value }: { value: string }): unknown
}) {
  const group = useRef<HTMLDivElement>(null)
  const [
    busy,
    run,
  ] = useBusy()
  const chosen = Math.max(
    0,
    options.findIndex(option => option.value === value),
  )

  const radios = () => [...group.current?.querySelectorAll<HTMLButtonElement>('[role=radio]') ?? []]

  const choose = ({ index }: { index: number }) => {
    const option = options[(index + options.length) % options.length]!
    radios()[options.indexOf(option)]?.focus()

    if (option.value !== value && !option.blocked) {
      run({ save: () => onChange({ value: option.value }) })
    }
  }

  return (
    <div
      ref={group}
      className={`segmented inline-flex flex-wrap ${chips ? 'gap-1.5' : 'gap-0.5 rounded-control border border-line bg-raised p-0.5'}`}
      role="radiogroup"
      aria-label={label}
      aria-busy={busy}
      onKeyDown={event => {
        const step = STEPS[event.key]

        if (step) {
          event.preventDefault()
          const focused = radios().findIndex(radio => radio === event.target)
          choose({ index: focused + step })
        }
      }}
    >
      {options.map((
        option,
        index,
      ) => chips ? (
        <ChipButton
          key={option.value}
          role="radio"
          look={index === chosen ? 'selected' : 'plain'}
          icon={option.icon}
          aria-checked={index === chosen}
          tabIndex={index === chosen ? 0 : -1}
          onClick={() => choose({ index })}
        >{option.label}
        </ChipButton>
      ) : (
        <Tooltip
          key={option.value}
          asChild
          pressable={!!option.blocked}
          content={option.blocked ?? option.hint}
        >
          <button
            type="button"
            className="inline-flex min-h-6 cursor-pointer items-center gap-1.25 rounded-compact border-0 bg-transparent px-2.5 py-0.75 text-ui text-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold-line aria-checked:bg-surface aria-checked:text-ink aria-checked:shadow-segment aria-disabled:cursor-not-allowed aria-disabled:opacity-45 aria-checked:[&_svg]:text-gold"
            role="radio"
            aria-checked={index === chosen}
            aria-disabled={option.blocked ? true : undefined}
            aria-description={option.blocked}
            tabIndex={index === chosen ? 0 : -1}
            onClick={() => choose({ index })}
          >
            {option.icon && <Icon name={option.icon} size={ICON_SIZE.inline} />}
            <span className={iconsOnPhone ? 'max-phone:sr-only' : undefined}>{option.label}</span>
          </button>
        </Tooltip>
      ))}
    </div>
  )
}
