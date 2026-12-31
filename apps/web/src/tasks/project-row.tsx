import { activateDisclosure } from '#web-shared/ui/disclosure.ts'
import { useRememberedScroll } from '#web-app/remembered-scroll.ts'
import { sessionViewKey } from '#web-app/session-view.ts'
import { timeUIFlow, finishAfterPaint } from '#web-app/ui-metrics.ts'
import { FoldContent } from '#web-shared/ui/fold-content.tsx'
import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react'
import type { ViewPreferences } from '#preferences/model.ts'
import { useDropZone, useSortItem, useSortState, nestingRefusal, type SortItem } from '#web-shared/ui/sortable.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { useCardSize } from './presentation.ts'
import { shareFreeHeight } from './shared-list-height.ts'
import { ProjectRowHeader } from './project-row-header.tsx'
import { SortablePanel } from '#web-shared/ui/sortable-panel.tsx'
import { ProjectFilters, ProjectSearch } from './project-filter.tsx'
import { useProjectFilter, type FilteredTasks } from './use-project-filter.ts'
import { IDEAS_COLUMN, taskSortScope, type ProjectColumnData } from './project-view.ts'

export function ProjectRows({
  titanId,
  listRef,
  children,
}: {
  titanId: string
  // eslint-disable-next-line othrys/object-params -- React supplies the ref node.
  listRef(node: HTMLDivElement | null): void
  children: ReactNode
}) {
  const remembered = useRememberedScroll({
    key: sessionViewKey({
      scope: 'rows',
      id: titanId,
      field: 'scroll',
    }),
  })
  const rememberedRef = remembered.ref
  const element = useRef<HTMLDivElement | null>(null)
  const ref = useCallback(
    // eslint-disable-next-line othrys/object-params -- React supplies the ref node.
    (node: HTMLDivElement | null) => {
      element.current = node
      rememberedRef(node)
      listRef(node)
    },
    [
      rememberedRef,
      listRef,
    ],
  )
  useLayoutEffect(
    () => {
      const rows = element.current

      return rows ? shareFreeHeight({ rows }) : undefined
    },
    [],
  )

  const { saved: cardWidth } = useCardSize({ field: 'cardWidth' })

  return (
    <div
      ref={ref}
      style={runtimeStyle({ floatingCard: cardWidth === undefined ? undefined : `${cardWidth}px` })}
      data-sort-surface={`project-rows:${titanId}`}
      className="project-rows flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto p-2 max-phone:bg-raised"
      role="list"
      aria-label="Projects"
    >
      {children}
    </div>
  )
}

export function ProjectRow({
  column,
  titanId,
  view,
  save,
  dropProject,
  state,
  openTasks,
  statusOf,
  children,
  create,
  pause,
  holdsOpenCard = false,
}: Pick<Parameters<typeof useProjectFilter>[0], 'state' | 'statusOf'> & {
  openTasks: string[]
  pause?: ReactNode
  holdsOpenCard?: boolean
  column: ProjectColumnData
  titanId: string
  view: ViewPreferences
  save({ patch }: { patch: Record<string, unknown> }): Promise<boolean>
  dropProject?: string
  children({
    tasks,
    clearFilter,
  }: {
    tasks: FilteredTasks
    clearFilter(): void
  }): ReactNode
  create(): void
}) {
  const open = !view.workspace.foldedProjects.includes(column.id)
  const {
    filter,
    tasks,
    active: filtered,
    searchable,
    search,
    choose,
    clear,
  } = useProjectFilter({
    titanId,
    column,
    state,
    open: openTasks,
    statusOf,
  })
  const nothingFound = filtered && !tasks.onBoard.length && !tasks.offBoard.length
  const outdentZone = useDropZone({
    item: {
      id: column.id,
      kind: 'task',
      scope: column.id,
      titan: titanId,
      zone: 'outdent',
    },
  })
  const ideasZoneItem: SortItem = {
    id: column.id,
    kind: 'task',
    scope: taskSortScope({
      titanId,
      column: IDEAS_COLUMN,
    }),
    titan: titanId,
    zone: 'project',
  }
  const ideasZone = useDropZone({
    item: ideasZoneItem,
    disabled: !dropProject,
  })

  const changeOpen = ({ open: next }: { open: boolean }) => {
    const finish = timeUIFlow({
      surface: 'workspace',
      titanId,
      action: next ? 'row.open' : 'row.close',
    })
    void save({
      patch: {
        workspace: {
          foldedProjects: { [column.id]: !next },
        },
      },
    })
    finishAfterPaint({ finish })
  }

  const toggle = () => activateDisclosure({
    open,
    show: () => changeOpen({ open: true }),
    hide: () => changeOpen({ open: false }),
  })

  const pinned = column.id === IDEAS_COLUMN
  const sort = useSortItem({
    item: {
      id: column.id,
      kind: 'project',
      scope: 'projects',
      titan: titanId,
    },
    disabled: pinned,
  })
  const sortNode = sort.setNodeRef
  const ideasNode = ideasZone.setNodeRef
  const rowRef = useCallback(
    // eslint-disable-next-line othrys/object-params -- React supplies the ref node.
    (node: HTMLElement | null) => {
      sortNode(node)
      ideasNode(node)
    },
    [
      sortNode,
      ideasNode,
    ],
  )
  const dragging = useSortState()
  const lifted = dragging.active?.kind === 'project' && dragging.active.id === column.id
    && dragging.active.titan === titanId
  const overRow = dragging.over?.id === column.id && dragging.over.titan === titanId
  const over = overRow ? dragging.over : null

  const outdentSource = dragging.shift && dragging.active?.parent ? dragging.active : null
  const outdentArmed = !!outdentSource && over?.zone === 'outdent' && !nestingRefusal({
    source: outdentSource,
    target: over,
  })
  const ideasArmed = !!dropProject && !dragging.shift && over?.zone === 'project'
  const armedLook = outdentArmed || ideasArmed ? 'bg-gold-wash ring-2 ring-gold ring-inset' : ''

  return (
    <SortablePanel
      as="section"
      surface="column"
      layout={false}
      initial={false}
      ref={rowRef}
      data-sort-key={sort.key}
      lifted={lifted}
      className={`project-row group/project relative flex flex-none flex-col rounded-lg wrap-anywhere ${armedLook}`}
      data-column={column.id}
      data-open={open}
      data-outdent-armed={outdentArmed}
      data-ideas-armed={ideasArmed}
      data-sort-id={column.id}
      data-sort-kind="project"
      data-sort-scope="projects"
      data-sort-disabled={pinned}
      role="listitem"
      aria-label={column.title}
    >
      <ProjectRowHeader
        column={column}
        open={open}
        drag={sort}
        movable={!pinned}
        toggle={toggle}
        create={create}
        pause={pause}
        search={open && searchable && (
          <ProjectSearch
            title={column.title}
            filter={filter}
            search={search}
            choose={choose}
          />
        )}
      />
      {open && (
        <ProjectFilters
          title={column.title}
          filter={filter}
          choose={choose}
        />
      )}
      <FoldContent
        open={open}
        keep={holdsOpenCard}
        ref={outdentZone.setNodeRef}
        className="project-row-cards block min-w-0 px-2 pt-4 pb-2 not-has-[[data-task],.task-create]:p-0"
      >
        <div className="project-card-grid relative flex w-full flex-col gap-2">
          {children({
            tasks,
            clearFilter: clear,
          })}
          {nothingFound && <p className="empty" role="status">No matching tasks.</p>}
        </div>
      </FoldContent>
    </SortablePanel>
  )
}
