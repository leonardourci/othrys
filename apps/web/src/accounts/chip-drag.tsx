import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { DndContext, DragOverlay, MouseSensor, useDraggable, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core'
import type { Candidate } from '#accounts/dispatch-config.ts'
import type { LevelName } from '#accounts/levels.ts'
import { DRAG_AUTO_SCROLL, DragPreview, dragSnapshot } from '#web-shared/ui/drag-preview.tsx'
import type { ChipPlace } from './use-levels.ts'

export type ChipSource = { kind: 'model' } & ChipPlace | {
  kind: 'account'
  name: string
}

export interface ChipTarget {
  level: LevelName
  before?: Candidate
}

const ACTIVATION_DISTANCE = 6

const visibleChipFirst: CollisionDetection = ({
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
  const hits = droppableContainers
    .filter(({ node }) => node.current && underPointer.includes(node.current))
    .map(({ id }) => ({ id }))
  const chip = hits.filter(hit => String(hit.id).startsWith('slot:'))

  return chip.length ? chip : hits
}

const Over = createContext<string | undefined>(undefined)

type Data = { data?: Record<string, unknown> }

const sourceOf = ({ data }: Data) => data?.source as ChipSource | undefined
const targetOf = ({ data }: Data) => data?.target as ChipTarget | undefined

export function ChipDragArea({
  drop,
  children,
}: {
  drop({
    source,
    target,
  }: {
    source: ChipSource
    target: ChipTarget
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

  const source = useRef<ChipSource>(undefined)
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
      collisionDetection={visibleChipFirst}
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
        const landing = target && targetOf({ data: target.data.current })

        if (source.current && landing) {
          drop({
            source: source.current,
            target: landing,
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
  target,
  disabled = false,
  children,
}: {
  id: string
  disabled?: boolean
  source: ChipSource
  target?: ChipTarget
  children: ReactNode
}) {
  const over = useContext(Over)
  const drag = useDraggable({
    id: `drag:${id}`,
    data: { source },
    disabled,
  })
  const dropId = `slot:${id}`
  const slot = useDroppable({
    id: dropId,
    data: { target },
    disabled: disabled || !target,
  })
  const marked = over === dropId

  return (
    <span
      ref={drag.setNodeRef}
      {...drag.listeners}
      data-drag-chip=""
      data-drop-before={marked || undefined}
      className={`relative inline-flex max-w-full min-w-0 before:absolute before:top-0 before:bottom-0 before:-left-1 before:w-0.5 before:rounded-full before:bg-gold before:opacity-0 data-drop-before:before:opacity-100 ${disabled ? '' : 'cursor-grab'} ${drag.isDragging ? 'opacity-0' : ''}`}
    ><span ref={slot.setNodeRef} className="inline-flex max-w-full min-w-0">{children}</span>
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
    data: { target: { level } },
  })

  return (
    <div ref={zone.setNodeRef} className="rounded-card outline-gold-line data-drop:outline data-drop:outline-dashed" data-drop={over === id || undefined}>
      {children}
    </div>
  )
}
