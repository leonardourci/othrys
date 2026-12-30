import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { pinnedFirst, shownTasks } from '#tasks/order.ts'
import { SubtaskList } from './project-tasks.tsx'
import { useFamilyFolds } from './task-view.ts'
import { useKept } from '#web-shared/stable.ts'
import { FoldContent } from '#web-shared/ui/fold-content.tsx'
import { SortablePanel } from '#web-shared/ui/sortable-panel.tsx'
import { useSortState, SortGroup } from '#web-shared/ui/sortable.tsx'
import { memo, useCallback, useEffect, useRef, type ReactNode, type ComponentProps } from 'react'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import type { CurrentAction } from '#chat/calls.ts'
import { movedOrder, type SortMove } from '#web-shared/ui/sortable.tsx'
import { taskRollup } from './project-view.ts'
import { leftBoard } from './task-filter.ts'
import type { ObservedStatus } from './observed-status.ts'

function Subtasks({
  children,
  ...props
}: ComponentProps<'div'>) {
  return <div {...props} className="subtasks mt-1.75 flex flex-col gap-1.75 border-l border-line pl-subtask">{children}</div>
}

export interface FamilyCard {
  card: Card
  status: ObservedStatus
  progress?: string
  childrenOpen?: boolean
  hasChildren?: boolean
  toggleChildren?(): void
}

interface FamilyRenderer {
  renderCard({
    card,
    status,
    progress,
    hasChildren,
    childrenOpen,
    toggleChildren,
  }: FamilyCard): ReactNode
}

function FamilyTask({
  family,
  renderCard,
}: FamilyRenderer & { family: FamilyCard }) {
  const status = useKept({ value: family.status })

  return renderCard({
    ...family,
    status,
  })
}

const FamilyPanel = memo(SortablePanel)

function DraggableFamily({
  id,
  titan,
  ...props
}: ComponentProps<typeof SortablePanel> & {
  id: string
  titan: string
}) {
  const drag = useSortState()
  const lifted = drag.active?.kind === 'task' && drag.active.id === id
    && drag.active.titan === titan

  return <FamilyPanel {...props} lifted={lifted} />
}

export function TaskFamily({
  card,
  titanId,
  state,
  actions,
  selected,
  preview,
  showsOffBoard,
  foundInside,
  renderCard,
}: {
  card: Card
  titanId: string
  state: TitanState
  actions: Record<string, CurrentAction>
  selected: string[]
  preview: SortMove | null
  showsOffBoard: boolean
  foundInside: boolean
} & FamilyRenderer) {
  const [
    folds,
    setFolds,
  ] = useFamilyFolds({ titanId })
  const expanded = folds[card.id] ?? false
  const setExpanded = useCallback(
    ({ open }: { open: boolean }) => {
      // eslint-disable-next-line othrys/object-params -- React owns functional state updaters.
      setFolds(current => ({
        ...current,
        [card.id]: open,
      }))
    },
    [
      card.id,
      setFolds,
    ],
  )
  const toggleChildren = useCallback(
    () => {
      // eslint-disable-next-line othrys/object-params -- React owns functional state updaters.
      setFolds(current => ({
        ...current,
        [card.id]: disclosureValue({
          current: current[card.id] ?? false,
          opened: true,
          closed: false,
        }),
      }))
    },
    [
      card.id,
      setFolds,
    ],
  )
  const {
    status,
    children,
    done,
  } = taskRollup({
    state,
    card,
    actions,
  })
  const sorted = shownTasks({
    state,
    cards: children,
  })
  const shown = preview?.kind === 'task' && preview.titan === titanId
    && !preview.nest && preview.scope === preview.targetScope
    ? pinnedFirst({
      cards: movedOrder({
        items: sorted,
        ...preview,
        key: ({ item }) => item.id,
      }),
    }) : sorted
  const previousCount = useRef(children.length)
  useEffect(
    () => {
      if (children.length > previousCount.current) {
        setExpanded({ open: true })
      }

      previousCount.current = children.length
    },
    [children.length],
  )
  const childSelected = children.some(child => selected.includes(child.id))

  const isListed = ({ child }: { child: Card }) => {
    const wasPicked = selected.includes(child.id) || showsOffBoard && leftBoard({ card: child })

    return !child.hidden || card.hidden || wasPicked
  }

  const childrenOpen = expanded || childSelected || foundInside
    || children.length > previousCount.current
  const showsSubtasks = childrenOpen && children.length > 0
  const className = `task-family min-w-0 task-family-sizing ${showsSubtasks ? 'col-span-full' : ''}`

  return (
    <DraggableFamily
      id={card.id}
      titan={titanId}
      layout={false}
      className={className}
      data-family={card.id}
    >
      <FamilyTask
        renderCard={renderCard}
        family={{
          card,
          status,
          progress: children.length ? `${done}/${children.length}` : undefined,
          hasChildren: children.length > 0,
          childrenOpen,
          toggleChildren: foundInside ? undefined : toggleChildren,
        }}
      />
      {children.length > 0 && (
        <FoldContent open={childrenOpen}>
          <Subtasks data-sort-surface={`children:${card.id}`}>
            <SortGroup namespace={`tasks:${titanId}`} id={`children:${card.id}`} items={shown.map(child => child.id)}>
              <SubtaskList
                items={shown.filter(child => isListed({ child }))}
                render={({ card: child }) => (
                  <DraggableFamily
                    id={child.id}
                    titan={titanId}
                    layout={false}
                    key={child.key}
                    data-child={child.id}
                  >
                    <FamilyTask
                      renderCard={renderCard}
                      family={{
                        card: child,
                        hasChildren: children.some(part => part.parentId === child.id),
                        status: taskRollup({
                          state,
                          card: child,
                          actions,
                        }).status,
                      }}
                    />
                  </DraggableFamily>
                )}
              />
            </SortGroup>
          </Subtasks>
        </FoldContent>
      )}
    </DraggableFamily>
  )
}
