import type { ComponentProps } from 'react'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip, ChipList } from './chip.tsx'
import { ChipOptions, type ChipOption } from './chip-picker.tsx'
import { Button } from './controls.tsx'
import { SearchedList, useListSearch } from './searched-list.tsx'

const HEIGHTS = {
  short: 'max-h-42',
  tall: 'max-h-82.5',
}

export const toggledFilter = ({
  filters,
  value,
}: {
  filters: string[]
  value: string
}) => filters.includes(value) ? filters.filter(filter => filter !== value) : [
  ...filters,
  value,
]

export function FilterChip({
  option: {
    label,
    icon,
    tone = '',
  },
  remove,
  ...props
}: Omit<ComponentProps<typeof Chip>, 'remove'> & {
  option: ChipOption
  remove(): void
}) {
  return (
    <Chip
      {...props}
      icon={icon}
      remove={{
        label: `Remove the filter ${label}`,
        run: remove,
      }}
    ><span className={`truncate ${tone}`}>{label}</span>
    </Chip>
  )
}

export function ClearFilters({
  text,
  ...props
}: Omit<ComponentProps<typeof Button>, 'children'> & { text: string }) {
  return <Button {...props} className="min-h-0 flex-none px-1 py-0.75 text-meta text-muted disabled:opacity-45">{text}</Button>
}

export function FilterChoices({
  label,
  searchLabel,
  options,
  filters,
  height = 'short',
  toggle,
}: {
  label: string
  searchLabel: string
  options: ChipOption[]
  filters: string[]
  height?: keyof typeof HEIGHTS
  toggle({ value }: { value: string }): void
}) {
  const search = useListSearch()
  const found = filterRows({
    rows: options.map(option => prepareRow({
      item: {
        ...option,
        title: option.label,
        detail: filters.includes(option.value) && <span className="flex-none! text-gold"><Icon name="check" size={ICON_SIZE.inline} /></span>,
      },
    })),
    query: search.query,
  }).map(match => match.row.item)

  return (
    <SearchedList
      inline
      focused
      label={searchLabel}
      search={search}
      hits={found.length}
      open={({ index }) => found[index] && toggle(found[index])}
    >
      <div className={`${HEIGHTS[height]} overflow-y-auto overscroll-contain`}>
        <ChipOptions
          several
          label={label}
          options={found}
          chosen={filters}
          row={search.row}
          choose={toggle}
        />
      </div>
    </SearchedList>
  )
}

export function ChosenFilters({
  label,
  options,
  filters,
  className = '',
  change,
}: {
  label: string
  options: ChipOption[]
  filters: string[]
  className?: string
  change({ filters }: { filters: string[] }): void
}) {
  if (!filters.length) {
    return null
  }

  return (
    <div className={`flex items-start gap-2 ${className}`} role="group" aria-label={label}>
      <ChipList className="min-w-0 flex-1">
        {options.filter(({ value }) => filters.includes(value)).map(option => (
          <FilterChip
            key={option.value}
            look="selected"
            option={option}
            remove={() => change({ filters: filters.filter(filter => filter !== option.value) })}
          />
        ))}
      </ChipList>
      <ClearFilters text="Clear filters" onClick={() => change({ filters: [] })} />
    </div>
  )
}
