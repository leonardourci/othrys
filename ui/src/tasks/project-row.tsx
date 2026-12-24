import { useRememberedScroll } from '#web-app/remembered-scroll.ts'
import { sessionViewKey } from '#web-app/session-view.ts'
import { timeUIFlow, finishAfterPaint } from '#web-app/ui-metrics.ts'
import { FoldContent } from '#web-shared/ui/fold-content.tsx'
import { useCallback, type ReactNode } from 'react'
import type { ViewPreferences } from '#preferences/model.ts'
import { useDropZone, useSortItem, useSortState, nestingRefusal, type SortItem } from '#web-shared/ui/sortable.tsx'
import { ProjectRowHeader } from './project-row-header.tsx'
import { SortablePanel } from '#web-shared/ui/sortable-panel.tsx'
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
  const ref = useCallback(
    // eslint-disable-next-line othrys/object-params -- React supplies the ref node.
    (node: HTMLDivElement | null) => {
      rememberedRef(node)
      listRef(node)
    },
    [
      rememberedRef,
      listRef,
    ],
  )

  return (
    <div
      ref={ref}
      data-sort-surface={`project-rows:${titanId}`}
      className="project-rows flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto rounded-xl border border-line bg-raised p-2 max-phone:rounded-none max-phone:border-0"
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
  children,
  create,
  pause,
  holdsOpenCard = false,
}: {
  pause?: ReactNode
  // An open card of this row floats on while the row is folded, so its cards stay mounted, hidden.
  holdsOpenCard?: boolean
  column: ProjectColumnData
  titanId: string
  view: ViewPreferences
  save({ patch }: { patch: Record<string, unknown> }): Promise<boolean>
  dropProject?: string
  children(): ReactNode
  create(): void
}) {
  const open = !view.workspace.foldedProjects.includes(column.id)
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

  const toggle = () => {
    const finish = timeUIFlow({
      surface: 'workspace',
      titanId,
      action: open ? 'row.close' : 'row.open',
    })
    void save({
      patch: {
        workspace: {
          foldedProjects: { [column.id]: open },
        },
      },
    })
    finishAfterPaint({ finish })
  }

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
  const showHint = dragging.active?.kind === 'task'
    && dragging.active.titan === titanId && dragging.active.column === column.id
    && !dragging.active.hasChildren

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
        hint={showHint}
        drag={sort}
        movable={!pinned}
        toggle={toggle}
        create={create}
        pause={pause}
      />
      <FoldContent
        open={open}
        keep={holdsOpenCard}
        ref={outdentZone.setNodeRef}
        data-sort-surface={`tasks:${titanId}:${column.id}`}
        className="project-row-cards block min-w-0 px-2 pt-1 pb-2"
      >
        <div className="project-card-grid relative w-full">
          {children()}
        </div>
      </FoldContent>
    </SortablePanel>
  )
}
