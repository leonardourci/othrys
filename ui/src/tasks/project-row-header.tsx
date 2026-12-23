import { motion } from 'motion/react'
import type { ReactNode, KeyboardEventHandler } from 'react'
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
  hint,
  drag,
  movable,
  toggle,
  create,
  pause,
}: {
  pause?: ReactNode
  column: ProjectColumnData
  open: boolean
  hint: boolean
  drag: RowDrag
  movable: boolean
  toggle(): void
  create(): void
}) {
  const keyDown = drag.listeners?.onKeyDown as KeyboardEventHandler<HTMLButtonElement> | undefined
  const chevron = open ? 'chevron_down' : 'chevron_right'

  return (
    <header data-row-header onPointerDown={drag.pointerDown} className="project-row-heading relative flex min-h-10.75 items-center gap-1 rounded-lg px-1 py-1 hover:bg-hover">
      <div className={`contents ${hint ? 'invisible' : ''}`} aria-hidden={hint}>
        {movable ? (
          <IconButton
            {...drag.attributes}
            onKeyDown={keyDown}
            ref={drag.setActivatorNodeRef}
            data-drag-handle
            size="small"
            icon="grip"
            label={`Move ${column.title}`}
          />
        ) : <span className="size-6 flex-none" aria-hidden />}
        <Button
          className="min-w-0 touch-none justify-start gap-1.5 any-pointer-coarse:touch-auto [&>strong]:truncate"
          data-column-heading={column.id}
          aria-expanded={open}
          aria-label={column.title}
          onClick={toggle}
        ><Icon name={chevron} size={ICON_SIZE.control} /><strong>{column.title}</strong>
        </Button>
        <ProjectCounts needsYou={column.needsYou} running={column.running} />
        {/* Beside the counts rather than at the far right, where an open card floats over the row. */}
        <div className="flex shrink-0 items-center gap-1">
          {pause}
          <IconButton icon="plus" label={`New task in ${column.title}`} onClick={create} />
        </div>
      </div>
      {hint && (
        <motion.p
          data-drag-column-hint
          role="status"
          className="absolute inset-x-2 inset-y-1 m-0 flex flex-wrap content-center items-center justify-center gap-x-1 text-center text-meta leading-tight text-gold"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
        >Hold <kbd className="inline-flex items-center gap-0.5 rounded border border-gold-line px-1 py-px font-sans font-medium">⇧ shift</kbd> and drop on a task to make it a sub-task
        </motion.p>
      )}
    </header>
  )
}
