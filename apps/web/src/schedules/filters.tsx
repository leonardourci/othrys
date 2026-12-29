import { useLayoutEffect, useRef, useState, type ComponentProps, type RefObject } from 'react'
import type { ScheduleView } from '#schedules/schedules.service.ts'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip, ChipButton, ChipList } from '#web-shared/ui/chip.tsx'
import { ChipOptions, type ChipOption } from '#web-shared/ui/chip-picker.tsx'
import { Button, Switch } from '#web-shared/ui/controls.tsx'
import { DisclosureChevron } from '#web-shared/ui/disclosure-chevron.tsx'
import { Popover } from '#web-shared/ui/popover.tsx'
import { SearchedList, useListSearch } from '#web-shared/ui/searched-list.tsx'
import type { ScheduleTitan } from './editor.tsx'

export const DELETED = 'deleted'
const DELETED_OPTION: ChipOption = {
  value: DELETED,
  label: 'Deleted',
  icon: 'trash',
}
const titanKey = ({ id }: { id: string }) => `titan:${id}`
const projectKey = ({ name }: { name: string }) => `project:${name}`

interface FilterKind {
  name: string
  many: string
  options: ChipOption[]
}

export function filterKinds({ titans }: { titans: ScheduleTitan[] }): FilterKind[] {
  const projects = new Set(titans.flatMap(titan => titan.projects.map(project => project.name)))

  return [
    {
      name: 'Titan',
      many: 'Titans',
      options: titans.map(({
        id,
        name,
        icon = 'titan',
      }) => ({
        value: titanKey({ id }),
        label: name,
        icon,
      })),
    },
    {
      name: 'Project',
      many: 'projects',
      options: [...projects].sort().map(name => ({
        value: projectKey({ name }),
        label: name,
        icon: 'project',
      })),
    },
  ]
}

export function projectName({
  entry,
  titans,
}: {
  entry: ScheduleView
  titans: ScheduleTitan[]
}): string | undefined {
  const { schedule } = entry

  if (schedule?.action.kind !== 'worker') {
    return undefined
  }

  const { project } = schedule.action
  const known = titans.flatMap(titan => titan.projects).find(({
    name,
    path,
  }) => project === name || project === path)

  return known?.name ?? project
}

export function passes({
  entry,
  filters,
  titans,
}: {
  entry: ScheduleView
  filters: string[]
  titans: ScheduleTitan[]
}): boolean {
  const owners = filters.filter(filter => filter.startsWith(titanKey({ id: '' })))
  const projects = filters.filter(filter => filter.startsWith(projectKey({ name: '' })))
  const project = projectName({
    entry,
    titans,
  })
  const owned = !owners.length || owners.includes(titanKey({ id: entry.schedule?.titanId ?? '' }))
  const inProject = !projects.length
    || !!project && projects.includes(projectKey({ name: project }))

  return owned && inProject
}

interface FilterProps {
  kinds: FilterKind[]
  filters: string[]
  change({ filters }: { filters: string[] }): void
}

const toggled = ({
  filters,
  value,
}: {
  filters: string[]
  value: string
}) => filters.includes(value) ? filters.filter(filter => filter !== value) : [
  ...filters,
  value,
]

function FilterChip({
  option: {
    label,
    icon,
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
    >{label}
    </Chip>
  )
}

function ClearAll({ ...props }: ComponentProps<typeof Button>) {
  return <Button {...props} className="min-h-0 flex-none px-1 py-0.75 text-meta text-muted disabled:opacity-45">Clear all</Button>
}

function FilterSelect({
  kind: {
    name,
    many,
    options,
  },
  filters,
  open,
  setOpen,
  toggle,
  remove,
}: {
  kind: FilterKind
  filters: string[]
  open: boolean
  setOpen({ open }: { open: boolean }): void
  toggle({ value }: { value: string }): void
  remove({ value }: { value: string }): void
}) {
  const search = useListSearch()
  const chosen = options.filter(({ value }) => filters.includes(value))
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
    <div className="flex flex-col gap-1.5">
      <h3 className="text-meta font-normal text-muted">{name}</h3>
      <div className={`relative flex min-h-9.5 rounded-card border bg-raised py-1.5 pr-8 pl-2 ${open ? 'border-gold-line' : 'border-line'}`}>
        <Button
          className="absolute inset-0 rounded-card px-2.5"
          aria-label={chosen.length ? `${name}: ${chosen.map(({ label }) => label).join(', ')}` : `${name}: all`}
          aria-expanded={open}
          onClick={() => {
            search.type({ query: '' })
            setOpen({ open: !open })
          }}
        >
          <span className="flex-1 text-left">{!chosen.length && `All ${many}`}</span>
          <DisclosureChevron expanded={open} size={ICON_SIZE.inline} />
        </Button>
        {!!chosen.length && (
          <ChipList className="pointer-events-none max-h-21 content-start overflow-y-auto">
            {chosen.map(option => (
              <FilterChip
                key={option.value}
                className="pointer-events-auto bg-surface!"
                option={option}
                remove={() => remove(option)}
              />
            ))}
          </ChipList>
        )}
      </div>
      {open && (
        <SearchedList
          inline
          focused
          label={`Search ${many}`}
          search={search}
          hits={found.length}
          open={({ index }) => found[index] && toggle(found[index])}
        >
          <div className="max-h-42 overflow-y-auto overscroll-contain">
            <ChipOptions
              several
              label={name}
              options={found}
              chosen={filters}
              row={search.row}
              choose={toggle}
            />
          </div>
        </SearchedList>
      )}
    </div>
  )
}

function FilterPanel({
  kinds,
  filters,
  change,
}: FilterProps) {
  const panel = useRef<HTMLDivElement>(null)
  const [
    open,
    setOpen,
  ] = useState<string>()

  const toggle = ({ value }: { value: string }) => change({
    filters: toggled({
      filters,
      value,
    }),
  })

  // The pressed control goes away with its filter, and Escape has to keep closing this panel.
  const holdFocus = () => panel.current?.focus()

  return (
    <div ref={panel} tabIndex={-1} className="flex flex-col gap-3.5 outline-0">
      <div className="-mb-1 flex items-center justify-between">
        <h2 className="font-brand">Filters</h2>
        <ClearAll
          disabled={!filters.length}
          onClick={() => {
            holdFocus()
            change({ filters: [] })
          }}
        />
      </div>
      {kinds.map(kind => (
        <FilterSelect
          key={kind.name}
          kind={kind}
          filters={filters}
          open={open === kind.name}
          setOpen={({ open }) => setOpen(open ? kind.name : undefined)}
          toggle={toggle}
          remove={({ value }) => {
            holdFocus()
            toggle({ value })
          }}
        />
      ))}
      <div className="flex items-center justify-between">
        <span>Show deleted</span>
        <Switch
          quiet
          label="Show deleted"
          checked={filters.includes(DELETED)}
          onChange={() => toggle({ value: DELETED })}
        />
      </div>
    </div>
  )
}

const FieldButton = ({ ...props }: ComponentProps<typeof Button>) => <Button {...props} variant="surface" className="self-stretch rounded-card border-line px-3.5" />

export function FilterPicker({
  chip = false,
  button,
  ...props
}: FilterProps & {
  // Small among the calendar's chips, as tall as the search field beside it.
  chip?: boolean
  button: RefObject<HTMLButtonElement | null>
}) {
  const active = props.filters.length

  return (
    <Popover
      label={active ? `Filter, ${active} active` : 'Filter'}
      tooltip={false}
      as={chip ? ChipButton : FieldButton}
      triggerRef={button}
      className="flex flex-none"
      below
      align="end"
      trigger={(
        <>
          <Icon name="filter" size={chip ? ICON_SIZE.badge : ICON_SIZE.inline} />
          <span>Filter</span>
          {!!active && <span className="hidden h-4.5 min-w-4.5 place-items-center rounded-full bg-gold-fill px-1 text-count font-bold text-gold-ink max-phone:grid">{active}</span>}
        </>
      )}
    >
      {() => <FilterPanel {...props} />}
    </Popover>
  )
}

// Chips that do not fit wrap onto a second row, which is cut off and inert.
export function ActiveFilters({
  kinds,
  filters,
  change,
  showAll,
}: FilterProps & { showAll(): void }) {
  const row = useRef<HTMLDivElement>(null)
  const [
    hidden,
    setHidden,
  ] = useState(0)
  const chosen = [
    ...kinds.flatMap(kind => kind.options),
    DELETED_OPTION,
  ].filter(({ value }) => filters.includes(value))
  const names = chosen.map(({ label }) => label).join()

  useLayoutEffect(
    () => {
      const element = row.current

      if (!element) {
        return
      }

      const measure = () => {
        const chips = [...element.children] as HTMLElement[]
        const first = chips[0]?.offsetTop
        setHidden(chips.filter(chip => chip.offsetTop !== first).length)
      }

      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(element)

      return () => observer.disconnect()
    },
    [names],
  )

  if (!filters.length) {
    return null
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5 self-center pl-4 max-phone:hidden" role="group" aria-label="Active filters">
      <div ref={row} className="flex h-8 min-w-0 flex-1 flex-wrap justify-end gap-x-1.5 gap-y-4 overflow-hidden py-1">
        {chosen.map((
          option,
          index,
        ) => (
          <FilterChip
            key={option.value}
            className="max-w-45!"
            inert={index >= chosen.length - hidden}
            option={option}
            remove={() => change({
              filters: toggled({
                filters,
                value: option.value,
              }),
            })}
          />
        ))}
      </div>
      {!!hidden && <ChipButton className="flex-none" aria-label={`${hidden} more filters`} onClick={showAll}>+{hidden}</ChipButton>}
      <ClearAll onClick={() => change({ filters: [] })} />
    </div>
  )
}
