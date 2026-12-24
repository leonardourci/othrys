import { useState } from 'react'
import { Chip, ChipList } from '#web-shared/ui/chip.tsx'
import type { ReactNode } from 'react'
import { AddMenu } from './add-menu.tsx'

export function NameChips({
  label,
  names,
  labelOf = ({ name }) => name,
  icon,
  remove,
  children,
}: {
  label: string
  names: string[]
  labelOf?({ name }: { name: string }): string
  icon?: string
  remove?({ name }: { name: string }): void
  children?: ReactNode
}) {
  return (
    <ChipList role="list" aria-label={label}>
      {names.map(name => (
        <Chip
          key={name}
          role="listitem"
          icon={icon}
          remove={remove && {
            label: `Remove ${labelOf({ name })}`,
            run: () => remove({ name }),
          }}
        >
          <span className="truncate font-mono">{labelOf({ name })}</span>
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
