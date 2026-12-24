import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { filterRows, prepareRow } from '#titan/suggestion-matches.ts'
import { AddChip } from '#web-shared/ui/chip.tsx'
import { Input } from '#web-shared/ui/controls.tsx'
import { Popover } from '#web-shared/ui/popover.tsx'
import { SuggestionPicker, type PickerItem } from '#web-shared/ui/suggestion-picker.tsx'

const STEPS: Record<string, number> = {
  ArrowDown: 1,
  ArrowUp: -1,
}

interface AddMenuProps {
  label: string
  field: string
  placeholder?: string
  items: PickerItem[]
  query: string
  // The words the items are picked by; leave it out when the items already follow the query.
  filter?: string
  empty: string
  // The items still belong to an earlier query; Enter waits for the new ones.
  loading?: boolean
  change({ query }: { query: string }): void
  add({ key }: { key: string }): void
  // What Tab makes of the marked item, such as the path into a folder.
  into?({ key }: { key: string }): string
}

function Choices({
  field: fieldLabel,
  placeholder,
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
      field.current?.focus()

      return () => change({ query: '' })
    },
    [],
  )

  const choose = ({ item }: { item: PickerItem }) => {
    if (!item.disabled) {
      add({ key: item.key })
      close()
    }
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

  const type = ({ text }: { text: string }) => {
    entered.current = false
    change({ query: text })
    setActive(0)
  }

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
      <Input
        ref={field}
        aria-label={fieldLabel}
        aria-controls={id}
        aria-activedescendant={marked && `${id}-${active}`}
        placeholder={placeholder}
        className={into ? 'font-mono' : undefined}
        spellCheck={false}
        value={query}
        onChange={event => type({ text: event.target.value })}
        onKeyDown={event => keys({ event })}
      />
      <SuggestionPicker
        id={id}
        inline
        className="h-60 overflow-y-auto"
        anchor={field}
        matches={matches}
        active={active}
        choose={choose}
        label={fieldLabel}
        empty={empty}
        hint={into ? 'Enter picks, Tab opens' : 'Tab or Enter picks'}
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
