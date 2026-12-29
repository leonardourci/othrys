import type { ScheduleView } from '#schedules/schedules.service.ts'
import { Chip } from '#web-shared/ui/chip.tsx'
import { ChipOptions, ChipPicker, type ChipOption } from '#web-shared/ui/chip-picker.tsx'
import type { ScheduleTitan } from './editor.tsx'

export const PAST = 'past'
const titanKey = ({ id }: { id: string }) => `titan:${id}`
const projectKey = ({ name }: { name: string }) => `project:${name}`

export function filterOptions({ titans }: { titans: ScheduleTitan[] }): ChipOption[] {
  const projects = new Set(titans.flatMap(titan => titan.projects.map(project => project.name)))

  return [
    ...titans.map(({
      id,
      name,
      icon = 'titan',
    }) => ({
      value: titanKey({ id }),
      label: name,
      icon,
      group: 'Titan',
    })),
    ...[...projects].sort().map(name => ({
      value: projectKey({ name }),
      label: name,
      icon: 'project',
      group: 'Project',
    })),
    {
      value: PAST,
      label: 'Finished and deleted',
      icon: 'log-days',
      group: 'Show',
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

// Filters of one group widen each other, filters of two groups narrow.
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

export function FilterChips({
  options,
  filters,
  change,
}: {
  options: ChipOption[]
  filters: string[]
  change({ filters }: { filters: string[] }): void
}) {
  const toggle = ({ value }: { value: string }) => change({
    filters: filters.includes(value) ? filters.filter(filter => filter !== value) : [
      ...filters,
      value,
    ],
  })

  return (
    <>
      <ChipPicker label="Schedules" icon="filter" text="Filter">
        {() => (
          <ChipOptions
            label="Filters"
            options={options}
            chosen={filters}
            choose={toggle}
          />
        )}
      </ChipPicker>
      {options.filter(({ value }) => filters.includes(value)).map(({
        value,
        label,
        icon,
      }) => (
        <Chip
          key={value}
          icon={icon}
          remove={{
            label: `Remove the filter ${label}`,
            run: () => toggle({ value }),
          }}
        >{label}
        </Chip>
      ))}
    </>
  )
}
