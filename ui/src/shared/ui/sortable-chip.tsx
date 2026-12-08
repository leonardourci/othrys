import type { ComponentProps, KeyboardEvent } from 'react'
import { Chip } from './chip.tsx'
import { Button } from './controls.tsx'
import { useSortItem, type SortItem } from './sortable.tsx'

function useSortableProps({
  item,
  disabledSort,
  className,
}: {
  item: SortItem
  disabledSort: boolean
  className: string
}) {
  const sort = useSortItem({
    item,
    disabled: disabledSort,
  })
  const attributes = disabledSort ? {} : sort.attributes
  const handleSortKey = sort.listeners?.onKeyDown

  return {
    className: `${className} ${sort.isDragging ? 'opacity-0' : ''}`,
    ref: sort.setNodeRef,
    ...attributes,
    ...sort.listeners,
    onKeyDown: handleSortKey
      ? (event: KeyboardEvent<HTMLButtonElement>) => handleSortKey(event)
      : undefined,
    'data-sort-key': sort.key,
    'data-sort-id': item.id,
    'data-sort-kind': item.kind,
    'data-sort-scope': item.scope,
  }
}

export function SortableChip({
  item,
  disabledSort = false,
  className = '',
  ...props
}: ComponentProps<typeof Chip> & {
  item: SortItem
  disabledSort?: boolean
}) {
  const sortable = useSortableProps({
    item,
    disabledSort,
    className,
  })

  return <Chip {...props} {...sortable} />
}

export function SortableMenuItem({
  item,
  disabledSort = false,
  className = '',
  onKeyDown,
  ...props
}: ComponentProps<typeof Button> & {
  item: SortItem
  disabledSort?: boolean
}) {
  const sortable = useSortableProps({
    item,
    disabledSort,
    className: disabledSort ? className : `${className} touch-none any-pointer-coarse:touch-auto`,
  })

  return (
    <Button
      {...props}
      {...sortable}
      role="menuitem"
      tabIndex={-1}
      onKeyDown={event => {
        onKeyDown?.(event)

        if (event.code === 'Space' && !event.defaultPrevented) {
          sortable.onKeyDown?.(event)
        }
      }}
    />
  )
}
