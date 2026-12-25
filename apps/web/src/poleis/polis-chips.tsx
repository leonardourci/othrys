import { useState, type ReactNode } from 'react'
import type { PageSettings } from '#settings/model.ts'
import { Chip, ChipList } from '#web-shared/ui/chip.tsx'
import { AddMenu } from './add-menu.tsx'

export function NameChips({
  label,
  names,
  labelOf = ({ name }) => name,
  icon,
  remove,
  removeLabel = 'Remove',
  stays = () => false,
  children,
}: {
  label: string
  names: string[]
  labelOf?({ name }: { name: string }): string
  icon?: string
  remove?({ name }: { name: string }): void
  removeLabel?: string
  stays?({ name }: { name: string }): boolean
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
          {labelOf({ name })}
        </Chip>
      ))}
      {children}
    </ChipList>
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
      field="Account"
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
      field="Project"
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
