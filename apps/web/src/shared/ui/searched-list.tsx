import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { composing } from '#web-shared/ime.ts'
import { useTouch } from '#web-shared/screen.ts'
import { SearchBar } from './search-bar.tsx'

const STEPS: Record<string, number> = {
  ArrowDown: 1,
  ArrowUp: -1,
}

export function useListSearch() {
  const id = useId()
  const [
    query,
    setQuery,
  ] = useState('')
  const [
    marked,
    mark,
  ] = useState<number>()

  return {
    id,
    query,
    marked,
    mark,
    type: ({ query }: { query: string }) => {
      setQuery(query)
      mark(query.trim() ? 0 : undefined)
    },
    row: ({ index }: { index: number }) => ({
      'id': `${id}-${index}`,
      'data-marked': index === marked || undefined,
    }),
  }
}

export function SearchedList({
  label,
  search: {
    id,
    query,
    marked,
    mark,
    type,
  },
  hits,
  pending = false,
  inline = false,
  focused = !inline,
  beside,
  open,
  children,
}: {
  label: string
  search: ReturnType<typeof useListSearch>
  hits?: number
  pending?: boolean
  inline?: boolean
  // Puts the cursor in the field as it appears, unless the screen is touch.
  focused?: boolean
  // A control that shares the field's line.
  beside?: ReactNode
  open?({ index }: { index: number }): void
  children: ReactNode
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const entered = useRef(false)
  const touch = useTouch()
  const markedRow = marked !== undefined && marked < (hits ?? 0) ? marked : undefined
  const markedId = markedRow === undefined ? undefined : `${id}-${markedRow}`

  useEffect(
    () => {
      if (!touch && focused) {
        field.current?.focus()
      }
    },
    [],
  )

  useEffect(
    () => {
      if (markedId) {
        document.getElementById(markedId)?.scrollIntoView({ block: 'nearest' })
      }
    },
    [markedId],
  )

  useEffect(
    () => {
      if (pending || !entered.current) {
        return
      }

      entered.current = false

      if (markedRow !== undefined) {
        open?.({ index: markedRow })
      }
    },
    [pending],
  )

  const empty = ({ event }: { event: KeyboardEvent }) => {
    if (event.key === 'Escape' && query && !composing({ event: event.nativeEvent })) {
      event.preventDefault()
      event.stopPropagation()
      type({ query: '' })
      field.current?.focus()
    }
  }

  const keys = ({ event }: { event: KeyboardEvent }) => {
    if (!open) {
      return
    }

    const step = STEPS[event.key]

    if (step && hits) {
      event.preventDefault()
      mark(Math.max(
        0,
        Math.min(
          hits - 1,
          markedRow === undefined ? 0 : markedRow + step,
        ),
      ))
    } else if (event.key === 'Enter') {
      event.preventDefault()

      if (pending) {
        entered.current = true
      } else if (markedRow !== undefined) {
        open({ index: markedRow })
      }
    }
  }

  const fill = inline ? '' : 'flex min-h-0 flex-1 flex-col'
  const nothing = query.trim() !== '' && hits === 0

  return (
    <div className={fill} onKeyDown={event => empty({ event })}>
      <div className={`flex gap-2 ${inline ? 'relative z-1 pb-2' : 'flex-none px-4 pt-2.5 pb-1.5'}`}>
        <div className="min-w-0 flex-1">
          <SearchBar
            label={label}
            placeholder={label}
            query={query}
            setQuery={({ query }) => {
              entered.current = false
              type({ query })
            }}
            inputRef={field}
            combobox={{
              expanded: true,
              controls: id,
              activeDescendant: markedId,
            }}
            onKeyDown={keys}
          />
        </div>
        {beside}
      </div>
      <div id={id} data-pending={pending || undefined} className={`transition-opacity data-pending:opacity-40 ${fill}`}>
        {nothing ? <p role="status" className={`text-ui text-muted ${inline ? 'py-1' : 'px-4 py-2'}`}>Nothing found.</p> : children}
      </div>
    </div>
  )
}
