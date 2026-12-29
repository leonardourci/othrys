import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { DndContext, DragOverlay, MouseSensor, useDraggable, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core'
import type { LevelName } from '#accounts/levels.ts'
import { DRAG_AUTO_SCROLL, DragPreview, dragSnapshot } from '#web-shared/ui/drag-preview.tsx'
import type { ChipPlace } from './use-levels.ts'

const ACTIVATION_DISTANCE = 6

const levelUnderPointer: CollisionDetection = ({
  droppableContainers,
  pointerCoordinates,
}) => {
  if (!pointerCoordinates) {
    return []
  }

  const underPointer = document.elementsFromPoint(
    pointerCoordinates.x,
    pointerCoordinates.y,
  )

  return droppableContainers
    .filter(({ node }) => node.current && underPointer.includes(node.current))
    .map(({ id }) => ({ id }))
}

const Over = createContext<string | undefined>(undefined)

type Data = { data?: Record<string, unknown> }

const sourceOf = ({ data }: Data) => data?.source as ChipPlace | undefined
const levelOf = ({ data }: Data) => data?.level as LevelName | undefined

export function ChipDragArea({
  drop,
  children,
}: {
  drop({
    chip,
    to,
  }: {
    chip: ChipPlace
    to: LevelName
  }): void
  children: ReactNode
}) {
  const sensors = useSensors(useSensor(
    MouseSensor,
    { activationConstraint: { distance: ACTIVATION_DISTANCE } },
  ))
  const [
    snapshot,
    setSnapshot,
  ] = useState<HTMLElement>()
  const [
    over,
    setOver,
  ] = useState<string>()

  const source = useRef<ChipPlace>(undefined)
  const dragging = snapshot !== undefined

  useEffect(
    () => {
      if (!dragging) {
        return
      }

      const keepWindowOpen = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault()
        }
      }

      window.addEventListener(
        'keydown',
        keepWindowOpen,
        true,
      )

      return () => window.removeEventListener(
        'keydown',
        keepWindowOpen,
        true,
      )
    },
    [dragging],
  )

  const end = () => {
    setSnapshot(undefined); setOver(undefined)
  }

  return (
    <DndContext
      sensors={sensors}
      autoScroll={DRAG_AUTO_SCROLL}
      collisionDetection={levelUnderPointer}
      onDragStart={({
        active,
        activatorEvent,
      }: DragStartEvent) => {
        source.current = sourceOf({ data: active.data.current })
        const element = (activatorEvent.target as Element | null)?.closest<HTMLElement>('[data-drag-chip]')

        if (element) {
          setSnapshot(dragSnapshot({ element }))
        }
      }}
      onDragOver={({ over: target }: DragOverEvent) => {
        setOver(target ? String(target.id) : undefined)
      }}
      onDragCancel={end}
      onDragEnd={({ over: target }: DragEndEvent) => {
        end()
        const landing = target && levelOf({ data: target.data.current })

        if (source.current && landing) {
          drop({
            chip: source.current,
            to: landing,
          })
        }
      }}
    >
      <Over value={over}>{children}</Over>
      <DragOverlay dropAnimation={null}>
        {snapshot && <DragPreview snapshot={snapshot} />}
      </DragOverlay>
    </DndContext>
  )
}

export function DraggableChip({
  id,
  source,
  children,
}: {
  id: string
  source: ChipPlace
  children: ReactNode
}) {
  const drag = useDraggable({
    id,
    data: { source },
  })

  return (
    <span
      ref={drag.setNodeRef}
      onMouseDown={event => {
        const inOpenPicker = (event.target as Element).closest('.popover-panel')

        if (!inOpenPicker) {
          drag.listeners?.onMouseDown?.(event)
        }
      }}
      data-drag-chip=""
      className={`inline-flex max-w-full min-w-0 cursor-grab ${drag.isDragging ? 'opacity-0' : ''}`}
    >{children}
    </span>
  )
}

export function DropLevel({
  level,
  children,
}: {
  level: LevelName
  children: ReactNode
}) {
  const over = useContext(Over)
  const id = `level:${level}`
  const zone = useDroppable({
    id,
    data: { level },
  })

  return (
    <div ref={zone.setNodeRef} className="rounded-card outline-gold-line data-drop:outline data-drop:outline-dashed" data-drop={over === id || undefined}>
      {children}
    </div>
  )
}
