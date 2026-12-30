import type { ReactNode, KeyboardEventHandler, TouchEventHandler } from 'react'
import type { useSortItem } from '#web-shared/ui/sortable.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ProjectCounts } from './project-counts.tsx'
import type { ProjectColumnData } from './project-view.ts'

type RowDrag = Pick<ReturnType<typeof useSortItem>, 'attributes' | 'listeners' | 'setActivatorNodeRef' | 'pointerDown'>

export function ProjectRowHeader({
  column,
  open,
  drag,
  movable,
  toggle,
  create,
  pause,
  search,
}: {
  pause?: ReactNode
  search?: ReactNode
  column: ProjectColumnData
  open: boolean
  drag: RowDrag
  movable: boolean
  toggle(): void
  create(): void
}) {
  const keyDown = drag.listeners?.onKeyDown as KeyboardEventHandler<HTMLButtonElement> | undefined
  const chevron = open ? 'chevron_down' : 'chevron_right'
  const sortKeys = movable ? drag.attributes : {}

  return (
    <header
      data-row-header
      data-touch-drag={movable || undefined}
      onPointerDown={drag.pointerDown}
      onTouchStart={drag.listeners?.onTouchStart as TouchEventHandler<HTMLElement> | undefined}
      className="project-row-heading @container relative mr-(--covered-by-cards) flex min-h-10.75 items-center gap-1 rounded-lg px-1 py-1 hover:bg-hover"
    >
      <Button
        {...sortKeys}
        onKeyDown={keyDown}
        ref={drag.setActivatorNodeRef}
        className="min-w-0 touch-none justify-start gap-1.5 any-pointer-coarse:touch-auto [&>strong]:truncate"
        data-column-heading={column.id}
        aria-expanded={open}
        aria-label={column.title}
        onClick={toggle}
      ><Icon name={chevron} size={ICON_SIZE.control} /><strong>{column.title}</strong>
      </Button>
      <ProjectCounts needsYou={column.needsYou} running={column.running} />
      {search}
      <div className="ml-auto flex shrink-0 items-center gap-1 @max-md:gap-0">
        {pause}
        <IconButton icon="plus" label={`New task in ${column.title}`} onClick={create} />
      </div>
    </header>
  )
}
