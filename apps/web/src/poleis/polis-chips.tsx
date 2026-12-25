import { useState, type ReactNode } from 'react'
import type { PageSettings } from '#settings/model.ts'
import { polisTone } from './polis-looks.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip, ChipList } from '#web-shared/ui/chip.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { AddMenu } from './add-menu.tsx'

export function NameChips({
  label,
  names,
  labelOf = ({ name }) => name,
  icon,
  remove,
  removeLabel = 'Remove',
  stays = () => false,
  mark,
  children,
}: {
  label: string
  names: string[]
  labelOf?({ name }: { name: string }): string
  icon?: string
  remove?({ name }: { name: string }): void
  removeLabel?: string
  stays?({ name }: { name: string }): boolean
  mark?({ name }: { name: string }): ReactNode
  children?: ReactNode
}) {
  return (
    <ChipList role="list" aria-label={label}>
      {names.map(name => (
        <Chip
          key={name}
          role="listitem"
          icon={icon}
          remove={remove && !stays({ name }) ? {
            label: `${removeLabel} ${labelOf({ name })}`,
            run: () => remove({ name }),
          } : undefined}
        >
          <span className="truncate">{labelOf({ name })}</span>
          {mark?.({ name })}
        </Chip>
      ))}
      {children}
    </ChipList>
  )
}

export function AlsoIn({
  poleis,
}: {
  poleis: {
    name: string
    iconId: string
    color?: string
  }[]
}) {
  if (!poleis.length) {
    return null
  }

  const text = `Also in ${poleis.map(({ name }) => name).join(', ')}`

  return (
    <Tooltip content={text}>
      <span role="img" aria-label={text} className="inline-flex gap-0.5">
        {poleis.map(polis => (
          <span key={polis.name} className={`inline-flex text-polis ${polisTone(polis)}`}>
            <Icon name={polis.iconId} size={ICON_SIZE.badge} />
          </span>
        ))}
      </span>
    </Tooltip>
  )
}

export function AddAccount({
  accounts,
  labelOf,
  connected,
  add,
}: {
  accounts: string[]
  labelOf({ name }: { name: string }): string
  connected: boolean
  add({ account }: { account: string }): void
}) {
  const [
    query,
    setQuery,
  ] = useState('')

  return (
    <AddMenu
      label="Add account"
      field="Search accounts"
      items={accounts.map(name => ({
        key: name,
        title: labelOf({ name }),
        detail: '',
        icons: ['you'],
      }))}
      query={query}
      filter={query}
      empty="No account matches."
      disabled={!connected}
      change={({ query }) => setQuery(query)}
      add={({ key }) => add({ account: key })}
    />
  )
}

export function AttachProject({
  projects,
  polis,
  connected,
  attach,
}: {
  projects: PageSettings['projects']
  polis: string
  connected: boolean
  attach({ project }: { project: string }): void
}) {
  const [
    query,
    setQuery,
  ] = useState('')
  const others = Object.entries(projects).filter(([
    , { poleis },
  ]) => !poleis.includes(polis))

  if (!others.length) {
    return null
  }

  return (
    <AddMenu
      label="Attach project"
      field="Search projects"
      items={others.map(([
        name,
        { poleis },
      ]) => ({
        key: name,
        title: name,
        detail: poleis.join(', '),
        icons: ['project'],
      }))}
      query={query}
      filter={query}
      empty="No project matches."
      disabled={!connected}
      change={({ query }) => setQuery(query)}
      add={({ key }) => attach({ project: key })}
    />
  )
}
