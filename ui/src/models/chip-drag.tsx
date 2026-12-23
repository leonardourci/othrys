import { createContext, useContext, useState, type ReactNode } from 'react'
import { DndContext, DragOverlay, MouseSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core'
import type { LevelName } from '#workers/levels.ts'
import { DragPreview, dragSnapshot } from '#web-shared/ui/drag-preview.tsx'

// Model chips and account chips drag the same way: the chip follows the pointer and a gold mark shows where it lands.
export type ChipSource = {
  kind: 'model'
  level: LevelName
  index: number
} | {
  kind: 'account'
  name: string
}

export interface ChipTarget {
  level: LevelName
  // The chip the dragged one lands before; absent for the end of the level.
  index?: number
}

const ACTIVATION_DISTANCE = 6

// Under the pointer, a chip wins over the level around it, so a drop on a chip lands before it.
// eslint-disable-next-line othrys/object-params -- dnd-kit owns the collision detection signature.
const chipFirst: CollisionDetection = args => {
  const hits = pointerWithin(args)
  const chip = hits.filter(hit => String(hit.id).startsWith('slot:'))

  return chip.length ? chip : hits
}

const Over = createContext<string | undefined>(undefined)

type Data = { data?: Record<string, unknown> }

const sourceOf = ({ data }: Data) => data?.source as ChipSource | undefined
const targetOf = ({ data }: Data) => data?.target as ChipTarget | undefined

// Dragging is for a mouse only; the chip's menu moves it by keyboard and on a phone.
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

  const end = () => {
    setSnapshot(undefined); setOver(undefined)
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={chipFirst}
      onDragStart={({ activatorEvent }: DragStartEvent) => {
        const element = (activatorEvent.target as Element | null)?.closest<HTMLElement>('[data-drag-chip]')

        if (element) {
          setSnapshot(dragSnapshot({ element }))
        }
      }}
      onDragOver={({ over: target }: DragOverEvent) => {
        setOver(target ? String(target.id) : undefined)
      }}
      onDragCancel={end}
      onDragEnd={({
        active,
        over: target,
      }: DragEndEvent) => {
        end()
        const source = sourceOf({ data: active.data.current })
        const landing = target && targetOf({ data: target.data.current })

        if (source && landing) {
          drop({
            source,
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
  // A model chip is also a landing spot: a chip dropped on it lands before it.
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
      // eslint-disable-next-line othrys/object-params -- React ref callback.
      ref={element => {
        drag.setNodeRef(element); slot.setNodeRef(element)
      }}
      {...drag.listeners}
      data-drag-chip=""
      data-drop-before={marked || undefined}
      className={`relative inline-flex max-w-full min-w-0 before:absolute before:top-0 before:bottom-0 before:-left-1 before:w-0.5 before:rounded-full before:bg-gold before:opacity-0 data-drop-before:before:opacity-100 ${disabled ? '' : 'cursor-grab'} ${drag.isDragging ? 'opacity-0' : ''}`}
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
    data: { target: { level } },
  })

  return (
    <div ref={zone.setNodeRef} className="rounded-card outline-gold-line data-drop:outline data-drop:outline-dashed" data-drop={over === id || undefined}>
      {children}
    </div>
  )
}
