import type { ComponentProps, KeyboardEventHandler } from 'react'
import type { DraggableAttributes } from '@dnd-kit/core'
import { Button } from './controls.tsx'
import { useSortItem, type SortItem } from './sortable.tsx'

export function useSortableProps({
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
  const attributes: Partial<DraggableAttributes> = disabledSort ? {} : sort.attributes

  return {
    className: `${className} ${sort.isDragging ? 'opacity-0' : ''}`,
    ref: sort.setNodeRef,
    ...attributes,
    ...sort.listeners,
    onKeyDown: sort.listeners?.onKeyDown as KeyboardEventHandler<HTMLButtonElement> | undefined,
    'data-sort-key': sort.key,
    'data-sort-id': item.id,
    'data-sort-kind': item.kind,
    'data-sort-scope': item.scope,
  }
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
