import { memo, useMemo, useRef, useState, type MouseEvent } from 'react'
import type { Card } from '#tasks/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { TouchSelectionLayer } from '#web-chat/touch-selection-layer.tsx'
import { useOwnSelectionEnabled } from '#web-chat/touch-selection.ts'
import { clock } from '#web-shared/time.ts'
import type { ChipOption } from '#web-shared/ui/chip-picker.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { CollapsibleText } from '#web-shared/ui/disclosure.tsx'
import { FilterButton } from '#web-shared/ui/filter-button.tsx'
import { ChosenFilters, FilterChoices, toggledFilter } from '#web-shared/ui/filter-choices.tsx'
import { SearchedList, useListSearch } from '#web-shared/ui/searched-list.tsx'
import { WhenSeen } from '#web-shared/ui/when-seen.tsx'
import { useModelName } from '#web-accounts/model-names.ts'
import { activityEntries, matchingEntries, type ActivityEntry, type ActivityKind } from '#tasks/activity.ts'
import { LinkChip } from './card-links.tsx'
import { OwnTask } from './task-reference.tsx'
import { shortTime, UpdateLine } from './update-rows.tsx'
import { useCardUpdates } from './use-card-updates.ts'

const KINDS: Record<ActivityKind, {
  label: string
  icon: string
  tone: string
}> = {
  decision: {
    label: 'Decisions',
    icon: 'decision',
    tone: 'bg-gold-wash text-gold',
  },
  learning: {
    label: 'Learnings',
    icon: 'learning',
    tone: 'bg-raised text-teal',
  },
  next: {
    label: 'Left to do',
    icon: 'next',
    tone: 'bg-raised text-blue',
  },
  message: {
    label: 'Messages',
    icon: 'comments',
    tone: 'bg-gold-wash text-gold',
  },
  report: {
    label: 'Reports',
    icon: 'report',
    tone: 'bg-raised text-blue',
  },
  status: {
    label: 'Status',
    icon: 'agent',
    tone: 'bg-raised text-muted',
  },
  link: {
    label: 'Links',
    icon: 'link',
    tone: 'bg-raised text-purple',
  },
}
const FILTERS: ChipOption[] = Object.entries(KINDS).map(([
  value,
  {
    label,
    icon,
  },
]) => ({
  value,
  label,
  icon,
}))

const LIST_START = /^(?:[-*+]|\d+\.)\s/

const entryTime = ({ at }: { at: string }) =>
  new Date(at).toDateString() === new Date().toDateString() ? clock({ at }) : shortTime({ at })

const isExpanded = ({ button }: { button: HTMLButtonElement }) => button.getAttribute('aria-expanded') === 'true'

function toggleLongText({ event }: { event: MouseEvent<HTMLLIElement> }) {
  const onControl = event.target instanceof Element && event.target.closest('a, button')

  if (onControl || getSelection()?.toString()) {
    return
  }

  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.show-more')]
  const closes = buttons.some(button => isExpanded({ button }))
  buttons.filter(button => isExpanded({ button }) === closes).forEach(button => button.click())
}

const entryOf = ({ target }: { target: Element }) => target.closest('[data-update]')

function ActivityFilter({
  filters,
  change,
}: {
  filters: string[]
  change({ filters }: { filters: string[] }): void
}) {
  return (
    <FilterButton label={filters.length ? `Filter activity, ${filters.length} active` : 'Filter activity'}>
      {() => (
        <FilterChoices
          label="Show activity"
          searchLabel="Search filters"
          options={FILTERS}
          filters={filters}
          height="tall"
          toggle={({ value }) => change({
            filters: toggledFilter({
              filters,
              value,
            }),
          })}
        />
      )}
    </FilterButton>
  )
}

const ActivityRow = memo(({
  entry: {
    id,
    at,
    kind,
    icon,
    title,
    mark,
    text,
    comments,
    link,
  },
}: {
  entry: ActivityEntry
}) => {
  const shown = KINDS[kind]
  const aboveList = LIST_START.test(text)
  const markPlace = aboveList ? 'block' : 'float-left mr-1'
  const tone = icon === 'check' ? 'bg-raised text-green' : shown.tone

  return (
    <li
      className="update-row border-b border-subtle px-1 py-2.75 skip-offscreen-row last:border-b-0 hover:[&:has(.show-more)]:rounded-md hover:[&:has(.show-more)]:bg-hover/55"
      data-update={id}
      data-kind={kind}
      onClick={event => toggleLongText({ event })}
    >
      <UpdateLine
        icon={icon ?? shown.icon}
        label={shown.label}
        tone={tone}
        at={at}
        time={entryTime({ at })}
        title={title}
      >
        {comments.map((
          {
            words,
            about,
          },
          index,
        ) => (
          <div key={index}>
            <CollapsibleText text={`“${words}”`} lines={5} />
            {about && <p className="muted small">{about}</p>}
          </div>
        ))}
        {text && (
          <CollapsibleText
            text={text}
            lines={5}
            lead={mark && <span className={`${markPlace} font-bold text-gold`}>{aboveList ? mark : `${mark} ·`}</span>}
          />
        )}
        {link && <div><LinkChip link={link} expanded /></div>}
      </UpdateLine>
    </li>
  )
})

export function TaskActivity({
  card,
  command,
  connected,
}: {
  card: Card
  command: Command
  connected: boolean
}) {
  const {
    list,
    loading,
    error,
    retry,
    loadOlder,
  } = useCardUpdates({
    task: card.id,
    command,
    connected,
    through: card.revision,
  })
  const root = useRef<HTMLDivElement>(null)
  const ownSelection = useOwnSelectionEnabled()
  const search = useListSearch()
  const [
    filters,
    setFilters,
  ] = useState<string[]>([])
  const [
    oldestFirst,
    setOldestFirst,
  ] = useState(false)
  const nameModel = useModelName()
  const entries = useMemo(
    () => activityEntries({
      cardId: card.id,
      events: list?.events ?? [],
      oldestFirst,
      nameModel,
    }),
    [
      card.id,
      list,
      oldestFirst,
      nameModel,
    ],
  )
  const shown = useMemo(
    () => matchingEntries({
      entries,
      query: search.query,
      kinds: filters,
    }),
    [
      entries,
      search.query,
      filters,
    ],
  )
  const hasOlder = list?.older !== undefined && !loading && !error
  const nothing = !shown.length && !loading && !error && !hasOlder

  return (
    <div
      ref={root}
      className="task-updates relative min-h-0 flex-1 overflow-visible wrap-anywhere"
      role="region"
      aria-label="Task activity"
      aria-busy={loading}
      tabIndex={0}
    >
      <SearchedList
        label="Search activity"
        search={search}
        inline
        beside={<ActivityFilter filters={filters} change={({ filters }) => setFilters(filters)} />}
      >
        <ChosenFilters
          className="pb-1"
          label="Active filters of the activity"
          options={FILTERS}
          filters={filters}
          change={({ filters }) => setFilters(filters)}
        />
        <div className="flex justify-end">
          <Button
            className="quiet px-1.5 py-0.5 text-meta text-muted"
            aria-label={oldestFirst ? 'Show newest updates first' : 'Show oldest updates first'}
            onClick={() => setOldestFirst(order => !order)}
          >{oldestFirst ? 'Oldest first ↑' : 'Newest first ↓'}
          </Button>
        </div>
        {hasOlder && oldestFirst && <WhenSeen load={loadOlder} />}
        {error && <p role="alert">{error} <Button onClick={retry}>Try again</Button></p>}
        {shown.length > 0 && (
          <ul role="list" className="m-0 list-none p-0">
            <OwnTask.Provider value={card.id}>
              {shown.map(entry => <ActivityRow key={entry.id} entry={entry} />)}
            </OwnTask.Provider>
          </ul>
        )}
        {hasOlder && !oldestFirst && <WhenSeen load={loadOlder} />}
        {loading && <p className="muted" role="status">Loading activity…</p>}
        {nothing && <p className="empty">{entries.length ? 'No matching activity.' : 'No activity yet.'}</p>}
      </SearchedList>
      {ownSelection && (
        <TouchSelectionLayer
          host={root}
          scope={entryOf}
          skip="button, summary"
          keep=".touch-copy-bar"
          copy
        />
      )}
    </div>
  )
}
