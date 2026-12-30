import type { ChipOption } from '#web-shared/ui/chip-picker.tsx'
import { FilterButton } from '#web-shared/ui/filter-button.tsx'
import { ChosenFilters, FilterChoices, toggledFilter } from '#web-shared/ui/filter-choices.tsx'
import { SearchBar, clearOnEscape } from '#web-shared/ui/search-bar.tsx'
import { StateDot } from './card-state.tsx'
import { statusColor } from './status-color.ts'
import { ALL_DONE, TASK_STATES, type TaskFilter } from './task-filter.ts'

const OPTIONS: ChipOption[] = [
  ...TASK_STATES,
  {
    value: ALL_DONE,
    label: 'All done cards',
    kind: 'done',
  },
].map(({
  value,
  label,
  kind,
}) => {
  const tone = statusColor({
    status: {
      kind,
      text: label,
    },
  })

  return {
    value,
    label,
    tone,
    mark: <StateDot tone={tone} />,
  }
})

interface ProjectFilterProps {
  title: string
  filter: TaskFilter
  choose({ states }: { states: string[] }): void
}

export function ProjectSearch({
  title,
  filter: {
    query,
    states,
  },
  search,
  choose,
}: ProjectFilterProps & { search({ query }: { query: string }): void }) {
  return (
    <>
      <div className={`min-w-16 flex-1 basis-16 ${query ? '' : '@max-2xs:not-focus-within:hidden'}`}>
        <SearchBar
          compact
          label={`Search ${title}`}
          placeholder="Search"
          query={query}
          setQuery={search}
          onKeyDown={({ event }) => clearOnEscape({
            event,
            query,
            clear: () => search({ query: '' }),
          })}
        />
      </div>
      <div className="@max-2xs:hidden">
        <FilterButton
          look="bare"
          label={states.length ? `Filter ${title}, ${states.length} active` : `Filter ${title}`}
        >
          {() => (
            <FilterChoices
              label="Show tasks"
              searchLabel="Search filters"
              options={OPTIONS}
              filters={states}
              height="tall"
              toggle={({ value }) => choose({
                states: toggledFilter({
                  filters: states,
                  value,
                }),
              })}
            />
          )}
        </FilterButton>
      </div>
    </>
  )
}

export function ProjectFilters({
  title,
  filter: { states },
  choose,
}: ProjectFilterProps) {
  return (
    <ChosenFilters
      className="mr-(--covered-by-cards) px-2 pt-0.5"
      label={`Active filters of ${title}`}
      options={OPTIONS}
      filters={states}
      change={({ filters }) => choose({ states: filters })}
    />
  )
}
