import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import { AddChip } from '#web-shared/ui/chip.tsx'
import { Popover } from '#web-shared/ui/popover.tsx'
import { SearchBar } from '#web-shared/ui/search-bar.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { SuggestionPicker, type PickerItem } from '#web-shared/ui/suggestion-picker.tsx'

const STEPS: Record<string, number> = {
  ArrowDown: 1,
  ArrowUp: -1,
}

interface AddMenuProps {
  label: string
  field: string
  icon?: string
  placeholder?: string
  items: PickerItem[]
  query: string
  filter?: string
  empty: string
  loading?: boolean
  change({ query }: { query: string }): void
  add({ key }: { key: string }): void
  into?({ key }: { key: string }): string
}

export function Choices({
  field: fieldLabel,
  icon,
  placeholder = fieldLabel,
  items,
  query,
  filter = '',
  empty,
  loading = false,
  change,
  add,
  into,
  close,
}: Omit<AddMenuProps, 'label'> & { close(): void }) {
  const id = useId()
  const field = useRef<HTMLTextAreaElement>(null)
  const entered = useRef(false)
  const touch = useTouch()
  const [
    active,
    setActive,
  ] = useState(0)
  const matches = filterRows({
    rows: items.map(item => prepareRow({ item })),
    query: filter,
  })
  const marked = matches[active]?.row.item
  useEffect(
    () => {
      if (!touch) {
        field.current?.focus()
      }

      return () => change({ query: '' })
    },
    [],
  )

  const type = ({ text }: { text: string }) => {
    entered.current = false
    change({ query: text })
    setActive(0)
  }

  const choose = ({ item }: { item: PickerItem }) => {
    if (item.disabled) {
      return
    }

    if (item.opens && into) {
      type({ text: into({ key: item.key }) })

      return
    }

    add({ key: item.key })
    close()
  }

  useEffect(
    () => {
      if (loading || !entered.current) {
        return
      }

      entered.current = false

      if (marked) {
        choose({ item: marked })
      }
    },
    [loading],
  )

  const keys = ({ event }: { event: KeyboardEvent }) => {
    const step = STEPS[event.key]

    if (step && matches.length) {
      event.preventDefault()
      setActive((active + step + matches.length) % matches.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()

      if (loading) {
        entered.current = true
      } else if (marked) {
        choose({ item: marked })
      }
    } else if (event.key === 'Tab' && !event.shiftKey && marked) {
      event.preventDefault()

      if (into) {
        type({ text: into({ key: marked.key }) })
      } else {
        choose({ item: marked })
      }
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <SearchBar
        inputRef={field}
        label={fieldLabel}
        icon={icon}
        combobox={{
          expanded: true,
          controls: id,
          activeDescendant: marked && `${id}-${active}`,
        }}
        placeholder={placeholder}
        query={query}
        setQuery={({ query }) => type({ text: query })}
        onKeyDown={keys}
      />
      <SuggestionPicker
        id={id}
        inline
        className="h-60"
        anchor={field}
        matches={matches}
        active={active}
        choose={choose}
        label={fieldLabel}
        empty={empty}
      />
    </div>
  )
}

export function AddMenu({
  label,
  disabled,
  ...props
}: AddMenuProps & { disabled: boolean }) {
  return (
    <Popover
      as={AddChip}
      label={label}
      below
      disabled={disabled}
      trigger={null}
    >
      {({ close }) => <Choices {...props} close={close} />}
    </Popover>
  )
}
