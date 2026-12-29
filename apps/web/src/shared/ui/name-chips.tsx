import type { ReactNode } from 'react'
import { Chip, ChipList } from './chip.tsx'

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
          remove={remove ? {
            label: `Remove ${labelOf({ name })}`,
            run: () => remove({ name }),
          } : undefined}
        >
          <span className="truncate">{labelOf({ name })}</span>
        </Chip>
      ))}
      {children}
    </ChipList>
  )
}
