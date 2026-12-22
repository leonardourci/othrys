import { ProjectPauseControl } from '#web-pauses/pause-control.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { useSessionView, sessionViewKey } from './session-view.ts'
import { useWorkspaceViewport } from './workspace-viewport.tsx'
import { afterTaskLayout, afterSteadyLayout } from '#web-tasks/scroll-task.ts'
import { WORKSPACE_SIZING, phoneLayout } from '#web-shared/card-sizing.ts'
import { ProjectTasks } from '#web-tasks/project-tasks.tsx'
import { ProfileSurface } from './profile-surface.tsx'
import { timeUIFlow } from './ui-metrics.ts'
import { FoldContent } from '#web-shared/ui/fold-content.tsx'
import { StatusNotice, StatusMessage, ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { createPortal } from 'react-dom'
import { TITAN_MARK, pickName } from '#titan/titan-names.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { taskMention } from '#titan/mentions.ts'
import { patchView, viewFor } from '#preferences/view.ts'
import { pickView } from '#settings/settings.ts'
import type { Card } from '#tasks/model.ts'
import { UPGRADE_COMMAND } from '#upgrade/model.ts'
import { useChatDrafts } from '#web-titan/chat-drafts.ts'
import { TitanComposerSources } from '#web-titan/composer-sources.tsx'
import { TitanChat } from '#web-titan/titan-chat.tsx'
import { TitanLabel, type TitanIdentity } from '#web-titan/titan-title.tsx'
import { storageKey } from '#web-titan/outbox.ts'
import { Oracle } from '#web-oracle/oracle.tsx'
import { PauseControl } from '#web-pauses/pause-control.tsx'
import { workspaceSearch } from '#web-oracle/workspaces.ts'
import { focusElement } from '#web-shared/ui/focus.ts'
import { useSaveView } from '#web-preferences/save-view.ts'
import { useViewTheme } from '#web-preferences/view-theme.ts'
import { useProjectIntents } from '#web-projects/project-resource.ts'
import { SettingsPage } from '#web-settings/settings-page.tsx'
import { sectionUrl } from '#web-settings/section-route.ts'
import { MemoryPage } from '#web-memory/memory-page.tsx'
import { useSharedSettings } from '#web-settings/shared-settings.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { PendingStatus } from '#web-shared/ui/pending-status.tsx'
import { useKept,useStableActions } from '#web-shared/stable.ts'
import { useScrollingClass } from '#web-shared/use-scrolling-class.ts'
import { TitanCard } from '#web-tasks/card.tsx'
import { ProjectCounts, ProjectRowLabel } from '#web-tasks/project-counts.tsx'
import { ProjectColumn } from '#web-tasks/project-column.tsx'
import { TaskChat } from '#web-tasks/task-chat.tsx'
import { TaskFamily, type FamilyCard } from '#web-tasks/task-family.tsx'
import { SortableMenuItem } from '#web-shared/ui/sortable-chip.tsx'
import { expandedTaskWidth } from '#web-tasks/project-layout.ts'
import { projectColumns, IDEAS_COLUMN, type ProjectColumnData } from '#web-tasks/project-view.ts'
import { taskProjectGroup } from '#tasks/order.ts'
import { Detail } from '#web-tasks/detail.tsx'
import { argument } from '#web-tasks/optimistic.ts'
import { observedStatus } from '#web-tasks/observed-status.ts'
import { TaskCreate,type TaskDraft } from '#web-tasks/task-create.tsx'
import { useTaskNavigation } from '#web-tasks/task-navigation.ts'
import { showTaskModal, useModalTask } from '#web-tasks/presentation.ts'
import { TaskReferencesProvider } from '#web-tasks/task-reference.tsx'
import { useTaskReferences } from '#web-tasks/task-references.ts'
import { ACCOUNT_SETTINGS } from '#web-workers/account-model-picker.tsx'
import { useInstallationPending } from '#web-workers/dispatch-resource.ts'
import { useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState } from 'react'
import { useTitan } from './connection.ts'
import { useTitanEdits } from './titan-edits.ts'
import { SortGroup, movedOrder, type SortMove } from '#web-shared/ui/sortable.tsx'
import { TitanChips, MenuTitle, titanWaiting } from './titan-chips.tsx'
import { useNavHidden } from './nav-visibility.ts'
import { shortcutLabel } from '#web-shared/shortcuts.ts'
import { Chip } from '#web-shared/ui/chip.tsx'
import { WaitingCount } from '#web-shared/ui/waiting-count.tsx'
import { Panel } from './panel.tsx'
import { titanViews,openingView,restoreView,usePersistView } from './restore.ts'
import { titanTitle } from './view.ts'
import type { Harness } from '#workers/providers.ts'

const NAV_SHORTCUT_LABEL = shortcutLabel({ id: 'hide-nav' })

export function TitanView({
  titan,
  active,
  edits,
  preview,
  navigatePage,
}: {
  titan: ReturnType<typeof useTitan>
  navigatePage: ReturnType<typeof useTitan>['navigate']
  active: boolean
  edits: ReturnType<typeof useTitanEdits>
  preview: SortMove | null
}) {
  const {
    state,
    command,
    connected,
    starting,
    offline,
    titanThread,
    titanQueue,
    upgrade,
    memory,
    actions,
    navigation,
    navigate,
    loading,
    loaded,
    error,
    checking,
  } = titan
  useEffect(
    () => {
      if (titan.creating) {
        setPage({ page: 'titan' })
        const frame = requestAnimationFrame(() => layer?.querySelector<HTMLElement>('.titan-chat .composer-text')?.focus())

        return () => cancelAnimationFrame(frame)
      }
    },
    [titan.viewKey],
  )
  const installationPending = useInstallationPending()
  const projectPending = useProjectIntents({ command })
  const restoreKey = storageKey({
    key: 'restore',
    titanId: titan.storageTitan,
  })
  const commentsKey = storageKey({
    key: 'comments',
    titanId: navigation.titanId,
  })
  const [restored] = useState(() => titanViews.get(titan.viewKey)
    ?? restoreView({ key: restoreKey }))
  const [
    pageView,
    setPageView,
  ] = useState(() => openingView({
    restored,
    titanId: navigation.titanId,
  }))
  const {
    expanded,
    revealed,
  } = pageView
  const page = navigation.page

  const setPage = ({ page }: { page: string }) => {
    if (page === navigation.page) {
      return
    }

    const finish = timeUIFlow({
      surface: 'workspace',
      titanId: navigation.titanId,
      action: page === 'titan' ? `${navigation.page}.close` : `${page}.open`,
    })
    const suffix = page === 'titan' ? '' : `${page}/`
    navigatePage({ url: `/titan/${encodeURIComponent(navigation.titanId)}/${suffix}` })
      .catch((error: Error) => notify({ text: error.message }))
      .finally(finish)
  }

  const [
    notice,
    setNotice,
  ] = useState<{ text: string } | null>(null)
  const chatDrafts = useChatDrafts({
    titanId: navigation.titanId,
    chat: TITAN_CARD,
    commentsKey,
    command,
    connected,
  })
  const [
    creatingTask,
    setCreatingTask,
  ] = useSessionView<{
    identity: string
    project?: string
    group?: string
    parent?: string
    draft?: TaskDraft
    version: number
  } | null>({
    key: sessionViewKey({
      scope: 'titan',
      id: titan.storageTitan,
      field: 'creatingTask',
    }),
    initial: null,
  })
  const taskFormVersion = useRef(creatingTask?.version ?? 0)
  // Another Titan's Add project request waits in the URL until that Titan opens.
  const [
    projectRequest,
    setProjectRequest,
  ] = useState(active && new URLSearchParams(location.search).has('add-project'))
  const [
    settingsQuery,
    setSettingsQuery,
  ] = useState('')
  const [
    accountSetup,
    setAccountSetup,
  ] = useState<Harness>()
  useEffect(
    () => {
      const open = (event: Event) => {
        if (!active) {
          return
        }

        const requested = (event as CustomEvent<{ harness?: Harness }>).detail.harness
        setAccountSetup(requested ?? 'claude')
        setSettingsQuery('Accounts')
        setPage({ page: 'settings' })
      }

      window.addEventListener(
        ACCOUNT_SETTINGS,
        open,
      )

      return () => window.removeEventListener(
        ACCOUNT_SETTINGS,
        open,
      )
    },
    [
      active,
      navigation.titanId,
      navigation.page,
      navigatePage,
    ],
  )
  useEffect(
    () => {
      if (page !== 'settings') {
        setAccountSetup(undefined)
      }
    },
    [page],
  )
  const [
    layer,
    setLayer,
  ] = useState<HTMLDivElement | null>(null)

  useEffect(
    () => {
      if (!notice) {
        return
      }

      const timer = setTimeout(
        () => setNotice(null),
        5000,
      )

      return () => clearTimeout(timer)
    },
    [notice],
  )

  const notify = useCallback(
    ({ text }: { text: string }) => {
      setNotice({ text })
    },
    [],
  )
  useScrollingClass()
  const modalTask = useModalTask({ titanId: navigation.titanId })
  const [
    columnRequest,
    setColumnRequest,
  ] = useState<{
    id: string
    key: string
  } | null>(creatingTask?.group
    ? {
      id: creatingTask.group,
      key: creatingTask.identity,
    } : null)
  const projectReveal = useRef<AbortController | null>(null)

  const cancelProjectReveal = () => {
    projectReveal.current?.abort()
    setColumnRequest(null)
  }

  const {
    selected,
    expandedIds,
    cards,
    cancelOpen,
    clearSelection,
    open,
    revealTask,
    close,
  } = useTaskNavigation({
    state,
    titanId: navigation.titanId,
    command,
    connected,
    notify,
    opening: cancelProjectReveal,
    view: {
      ...pageView,
      page: 'titan',
    },
    setView: setPageView,
  })
  usePersistView({
    workspace: navigation.titanId,
    viewKey: titan.viewKey,
    key: restoreKey,
    selected,
    expanded,
    revealed,
    page,
    scroll: restored.scroll,
    seq: state.seq,
  })
  const shared = useSharedSettings()
  const [
    startingView,
    setStartingView,
  ] = useState<ReturnType<typeof viewFor>>()
  useEffect(
    () => {
      if (!starting) {
        setStartingView(undefined)
      }
    },
    [starting],
  )
  const savedView = viewFor({
    state,
    settings: shared && pickView({ view: shared }),
  })
  const view = useKept({ value: starting && startingView ? startingView : savedView })
  const references = useTaskReferences({
    state,
    actions,
    connected,
  })
  useViewTheme({
    view,
    active,
  })

  const startUpgrade = async () => {
    try {
      await command({
        name: 'titan',
        args: [
          'send',
          `--text=${UPGRADE_COMMAND}`,
          '--event-id',
          crypto.randomUUID(),
        ],
      })
    } catch (error) {
      notify({ text: (error as Error).message })
    }
  }

  const shownTitan = edits.titans.find(h => h.id === navigation.titanId)
  const persistView = useSaveView({
    state,
    command,
    notify,
  })

  const save = useCallback<ReturnType<typeof useSaveView>>(
    async ({ patch }) => {
      if (starting) {
        setStartingView(current => patchView({
          state: {
            ...state,
            view: current ?? view,
          },
          input: patch,
        }))

        return true
      }

      return persistView({ patch })
    },
    [
      starting,
      state,
      view,
      persistView,
    ],
  )

  const createTask = ({
    project,
    group = IDEAS_COLUMN,
    parent,
  }: {
    project?: string
    group?: string
    parent?: string
  }) => {
    setPage({ page: 'titan' }); clearSelection()
    taskFormVersion.current++
    const refused = titan.edits.findLast(intent => {
      const {
        name,
        args,
      } = intent.patch
      const attempt = argument({
        args,
        flag: '--event-id',
      }) ?? intent.id
      const matchesForm = argument({
        args,
        flag: '--parent',
      }) === parent
      const refusedProject = argument({
        args,
        flag: '--project',
      })
      const destination = columns.find(column => column.id === group)
      let matchesProject = !refusedProject

      if (project !== undefined) {
        matchesProject = refusedProject === project
      } else if (destination && destination.repositories.length > 0) {
        matchesProject = refusedProject !== undefined
          && destination.repositories.includes(refusedProject)
      }

      return intent.stage === 'refused' && name === 'task' && args[0] === 'create'
        && matchesForm && matchesProject && !state.keys[`task:${attempt}`]
    })
    const draft = refused && {
      title: argument({
        args: refused.patch.args,
        flag: '--title',
      }) ?? '',
      description: argument({
        args: refused.patch.args,
        flag: '--brief',
      }) ?? '',
      prompt: argument({
        args: refused.patch.args,
        flag: '--prompt',
      }) ?? '',
      project: argument({
        args: refused.patch.args,
        flag: '--project',
      }),
      attempt: argument({
        args: refused.patch.args,
        flag: '--event-id',
      }) ?? refused.id,
    }
    setCreatingTask({
      identity: crypto.randomUUID(),
      project,
      group,
      version: taskFormVersion.current,
      draft,
      parent,
    })
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!document.activeElement?.closest('.task-create')) {
        focusElement({ selector: `[data-titan-workspace="${CSS.escape(navigation.titanId)}"] .task-create [aria-label="Task title"]` })
      }
    }))
  }

  const baseColumns = useMemo(
    () => projectColumns({
      state,
      cards,
      actions,
      order: view.workspace.projectOrder,
    }),
    [
      state,
      cards,
      actions,
      JSON.stringify(view.workspace.projectOrder),
    ],
  )
  const orderedColumns = preview?.kind === 'project' && preview.titan === navigation.titanId
    ? movedOrder({
      items: baseColumns,
      ...preview,
      key: ({ item }) => item.id,
    }) : baseColumns
  const columns = preview?.kind === 'task' && preview.titan === navigation.titanId
    && !preview.nest && preview.scope === preview.targetScope
    ? orderedColumns.map(column => ({
      ...column,
      cards: movedOrder({
        items: column.cards,
        ...preview,
        key: ({ item }) => item.id,
      }),
    })) : orderedColumns
  const viewport = useWorkspaceViewport()
  const expandedProjectWidths = new Map<string, number>()

  for (const id of expandedIds) {
    const card = state.cards[id]

    if (!card) {
      continue
    }

    const project = taskProjectGroup({
      state,
      card,
    })
    const width = expandedTaskWidth({ card })
    const previous = expandedProjectWidths.get(project) ?? 0
    expandedProjectWidths.set(
      project,
      Math.max(
        previous,
        width,
      ),
    )
  }

  const phone = phoneLayout({ width: viewport.width })
  const [
    kanban,
    setKanban,
  ] = useState<HTMLDivElement | null>(null)
  const revealPadding = phone ? 0 : WORKSPACE_SIZING.frameMargin / 2
  const titanFolded = view.workspace.collapsed && !phone
  const chatFolded = view.workspace.chatCollapsed && !phone
  const requestedProject = columnRequest
    ? state.projects?.find(project => project.path === columnRequest.id)
    : undefined
  const requestedId = requestedProject
    ? requestedProject.group?.id ?? requestedProject.name
    : columnRequest?.id
  const requestedColumnId = columns.find(column => column.id === requestedId)?.id
  useLayoutEffect(
    () => {
      if (!active) {
        cancelProjectReveal()

        return
      }

      const scroller = viewport.axis.current

      if (!columnRequest || !requestedColumnId || !kanban || !scroller) {
        return
      }

      const target = kanban.querySelector<HTMLElement>(`[data-column="${CSS.escape(requestedColumnId)}"]`)

      if (!target) {
        return
      }

      const controller = new AbortController()
      const { signal } = controller
      projectReveal.current = controller

      const reveal = async () => {
        if (!await afterTaskLayout({ signal }) || !await afterSteadyLayout({
          element: target,
          signal,
        })) {
          return
        }

        const viewport = scroller.getBoundingClientRect()
        const bounds = target.getBoundingClientRect()
        const availablePadding = Math.max(
          0,
          scroller.clientWidth - bounds.width,
        )
        const padding = Math.min(
          revealPadding,
          availablePadding,
        )
        const viewportLeft = viewport.left + scroller.clientLeft
        const left = scroller.scrollLeft + bounds.left - viewportLeft - padding
        scroller.scrollTo({
          left,
          behavior: 'instant',
        })

        setColumnRequest(current => current?.key === columnRequest.key ? null : current)
      }

      reveal()

      return () => controller.abort()
    },
    [
      active,
      kanban,
      columnRequest,
      requestedColumnId,
      revealPadding,
    ],
  )

  const requestProject = () => {
    if (view.workspace.collapsed || view.workspace.chatCollapsed) {
      save({
        patch: {
          workspace: {
            collapsed: false,
            chatCollapsed: false,
          },
        },
      })
    }

    setPage({ page: 'titan' })
    setProjectRequest(true)
  }

  const discussTask = ({ card }: { card: Card }) => {
    void save({ patch: { workspace: { chatCollapsed: false } } })
    chatDrafts.setDraft({
      text: `${chatDrafts.read().text}\nFor ${taskMention({
        id: card.id,
        title: card.title,
      })}: `.trimStart(),
    })
    requestAnimationFrame(() => layer?.querySelector<HTMLElement>('.titan-chat .composer-text')?.focus())
  }

  // Stable callbacks let unchanged cards retain their memoized render.
  const cardActions = useStableActions({
    actions: {
      notify,
      onEdit: cancelOpen,
      recoverSelection: ({ id }: { id: string }) => setPageView(view => {
        const recovered = view.selected && view.expanded.length

        return recovered ? view : {
          ...view,
          selected: view.selected ?? id,
          expanded: view.expanded.length ? view.expanded : [id],
        }
      }),
      open: ({
        id,
        pointer,
        focusPanel,
        modal,
      }: {
        id: string
        pointer?: boolean
        focusPanel?: boolean
        modal?: boolean
      }) => {
        if (!modal && expandedIds.includes(id)) {
          close({ id })

          return Promise.resolve(false)
        }

        if (phone && !modal) {
          return open({
            id,
            pointer,
            focusPanel,
            modal: true,
          }).then(opened => {
            if (opened && modalTask !== id) {
              showTaskModal({ id })
            }

            return opened
          })
        }

        return open({
          id,
          pointer,
          focusPanel,
          modal,
        })
      },
    },
  })
  const cardView = useKept({ value: view })

  const discussTaskById = ({ id }: { id: string }) => {
    const card = state.cards[id]

    if (!card) {
      return
    }

    open({
      id,
      focusPanel: false,
    })
    discussTask({ card })
  }

  const openSettings = ({ query }: { query: string }) => {
    setAccountSetup(undefined); setSettingsQuery(query); setPage({ page: 'settings' })
    requestAnimationFrame(() => focusElement({ selector: `[data-settings-titan="${CSS.escape(navigation.titanId)}"] .search-bar-input` }))
  }

  const revealProject = ({ id }: { id: string }) => {
    cancelOpen()
    projectReveal.current?.abort()
    setColumnRequest({
      id,
      key: crypto.randomUUID(),
    })
    save({
      patch: {
        workspace: {
          collapsed: false,
          foldedProjects: { [id]: false },
        },
      },
    })
  }

  const selectProject = ({ path }: { path: string }) => {
    setPage({ page: 'titan' })
    const project = state.projects?.find(project => project.path === path || project.name === path)
    const id = project?.group?.id ?? project?.name ?? path
    revealProject({ id })
  }

  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<{
        titan: string
        id?: string
        path?: string
        discuss?: boolean
        addProject?: boolean
      }>).detail

      if (detail.titan !== navigation.titanId) {
        return
      }

      if (detail.addProject) {
        requestProject()
      }

      if (detail.path) {
        selectProject({ path: detail.path })
      }

      if (detail.id) {
        if (detail.discuss) {
          discussTaskById({ id: detail.id })
        } else {
          revealTask({ id: detail.id })
        }
      }
    }

    window.addEventListener(
      'othrys:workspace-target',
      receive,
    )

    return () => window.removeEventListener(
      'othrys:workspace-target',
      receive,
    )
  })

  const oracleTarget = async ({
    id,
    path,
    titan: destination = navigation.titanId,
    discuss,
    addProject,
  }: {
    id?: string
    path?: string
    titan?: string
    discuss?: boolean
    addProject?: boolean
  }) => {
    await navigate({ url: `/titan/${encodeURIComponent(destination)}/` })

    window.dispatchEvent(new CustomEvent(
      'othrys:workspace-target',
      {
        detail: {
          titan: destination,
          id,
          path,
          discuss,
          addProject,
        },
      },
    ))
  }

  const oracleIds = titan.workspaces.filter(workspace => workspace.connected)
    .map(workspace => workspace.navigation.titanId)
    .join(':')
  const searchCommand = useMemo(
    () => workspaceSearch({
      ids: oracleIds.split(':').filter(Boolean),
      commandFor: titan.commandFor,
    }),
    [
      oracleIds,
      titan.commandFor,
    ],
  )
  const oracleWorkspaces = titan.workspaces.map(workspace => {
    const summary = navigation.titans.find(item => item.id === workspace.navigation.titanId)

    return {
      state: workspace.state,
      actions: workspace.actions,
      projects: summary?.projects ?? [],
      titan: {
        id: workspace.navigation.titanId,
        name: summary?.name ?? '',
        icon: summary?.icon ?? TITAN_MARK,
      },
    }
  })

  // The same command Titan's composer sends the owner's message with, scoped to the chosen Titan.
  const askTitan = ({
    id,
    text,
    event,
    onChecking,
  }: {
    id: string
    text: string
    event: string
    onChecking(): void
  }) => titan.commandFor({ id })({
    name: 'titan',
    args: [
      'send',
      `--text=${text}`,
      '--event-id',
      event,
    ],
    onChecking,
  })

  const openChat = async ({ id }: { id: string }) => {
    try {
      await navigate({
        url: new URL(
          `/titan/${encodeURIComponent(id)}/`,
          location.href,
        ).href,
      })
    } catch (error) {
      notify({ text: error instanceof Error ? error.message : String(error) })
    }
  }

  const oracleTitan = {
    id: navigation.titanId,
    name: shownTitan ? titanTitle(shownTitan) : 'Titan',
    icon: shownTitan?.icon ?? TITAN_MARK,
  }
  const askTargets = edits.titans.map(h => ({
    id: h.id,
    name: titanTitle(h),
    icon: h.icon ?? TITAN_MARK,
  }))
  const opening = navigation.titans.find(h => h.id === loading)
  const retryLabel = titan.creating ? 'Retry creating Titan' : 'Retry loading Titan'
  const others = edits.titans.filter(h => h.id !== navigation.titanId)
  const otherTitans = askTargets.filter(target => target.id !== navigation.titanId)
  const otherProjects = others.flatMap(h => h.projects.flatMap(p => p.path ? [
    {
      name: p.name,
      path: p.path,
      titan: titanTitle(h),
    },
  ] : []))

  const repositoryOptions = (state.projects ?? [])
    .filter(project => !project.detached)
    .map(project => ({
      value: project.name,
      label: project.name,
    }))

  const allProjectsFolded = columns.every(column =>
    view.workspace.foldedProjects.includes(column.id))

  const toggleAllProjects = () => {
    const allProjectIds = columns.map(column => column.id)
    const foldedProjects = Object.fromEntries(allProjectIds.map(id => [
      id,
      !allProjectsFolded,
    ]))
    save({ patch: { workspace: { foldedProjects } } })
  }

  const toggleTitan = () => {
    save({ patch: { workspace: { collapsed: !view.workspace.collapsed } } })
    requestAnimationFrame(() => layer?.scrollIntoView({
      inline: 'start',
      block: 'nearest',
    }))
  }

  const nav = useNavHidden({
    phone,
    active,
  })
  const titanNeedsYou = columns.reduce(
    (
      total,
      column,
    ) => total + (column.needsYou ?? 0),
    0,
  )
  const titanRunning = columns.reduce(
    (
      total,
      column,
    ) => total + (column.running ?? 0),
    0,
  )

  const showChat = () => {
    setPage({ page: 'titan' })
    save({
      patch: {
        workspace: {
          collapsed: false,
          chatCollapsed: false,
        },
      },
    })
    requestAnimationFrame(() => layer?.querySelector('.workspace-chat')?.scrollIntoView({
      inline: 'start',
      block: 'nearest',
    }))
  }

  const projectItem = ({ column }: { column: ProjectColumnData }) => {
    const pinned = column.id === IDEAS_COLUMN

    return (
      <SortableMenuItem
        key={column.id}
        item={{
          id: column.id,
          kind: 'project',
          scope: 'projects',
          titan: navigation.titanId,
        }}
        disabledSort={pinned || !connected}
        data-sort-disabled={pinned}
        variant="menu-choice"
        className="w-full flex-none"
        onClick={() => revealProject({ id: column.id })}
      >
        <span aria-hidden className="inline-flex w-3.5 flex-none! text-muted">{!pinned && <Icon name="grip" size={ICON_SIZE.inline} />}</span>
        <ProjectRowLabel
          title={column.title}
          needsYou={column.needsYou}
          running={column.running}
          cards={column.cards.length}
        />
      </SortableMenuItem>
    )
  }

  const pinnedColumns = columns.filter(column => column.id === IDEAS_COLUMN)
  const sortableColumns = columns.filter(column => column.id !== IDEAS_COLUMN)
  const titanMenu = (
    <>
      {shownTitan && <MenuTitle titan={shownTitan} />}
      <SortGroup id={`project-menu:${navigation.titanId}`} items={columns.map(column => column.id)}>
        {pinnedColumns.map(column => projectItem({ column }))}
        <div
          data-sort-surface={`project-menu:${navigation.titanId}`}
          className="project-list flex max-h-76.5 min-h-0 flex-col overflow-y-auto"
          role="group"
          aria-label="Projects"
        >
          {sortableColumns.map(column => projectItem({ column }))}
        </div>
      </SortGroup>
      <Button
        role="menuitem"
        tabIndex={-1}
        variant="menu-choice"
        className="w-full flex-none border-t-line! text-gold"
        disabled={!connected}
        onClick={requestProject}
      >
        <Icon name="plus" size={ICON_SIZE.inline} />
        <span>Add project</span>
      </Button>
      <div className="flex flex-none border-t border-line pt-1 [&>.button]:flex-1 [&>.button]:flex-col [&>.button]:gap-0.5 [&>.button]:px-1 [&>.button]:text-meta [&>.button]:text-muted">
        <Button role="menuitem" tabIndex={-1} onClick={toggleTitan}>
          <Icon name={view.workspace.collapsed ? 'summary_show' : 'summary_hide'} />
          {view.workspace.collapsed ? 'Unfold Titan' : 'Fold Titan'}
        </Button>
        <Button
          role="menuitem"
          tabIndex={-1}
          aria-label={allProjectsFolded ? 'Unfold all projects' : 'Fold all projects'}
          onClick={toggleAllProjects}
        >
          <Icon name={allProjectsFolded ? 'unfold_columns' : 'fold_columns'} />
          {allProjectsFolded ? 'Unfold all' : 'Fold all'}
        </Button>
        <Button
          role="menuitem"
          tabIndex={-1}
          aria-label={`Hide the nav (${NAV_SHORTCUT_LABEL})`}
          onClick={nav.toggle}
        >
          <Icon name="chevron_up" />
          Hide {NAV_SHORTCUT_LABEL}
        </Button>
      </div>
    </>
  )

  const navSheet = ({ close }: { close(): void }) => {
    const choose = ({ action }: { action(): void }) => {
      close()
      action()
    }

    return (
      <div className="nav-sheet flex min-h-0 flex-col gap-2 overflow-auto p-3 [&_h3]:px-1.75 [&_h3]:pt-2 [&_h3]:text-meta [&_h3]:tracking-eyebrow [&_h3]:text-muted [&_h3]:uppercase">
        <div className="flex flex-none flex-wrap gap-1.5 pb-1">
          {edits.titans.map(item => (
            <Chip
              key={item.id}
              variant="titan"
              className="min-h-11 min-w-11"
              aria-current={item.id === navigation.titanId ? 'page' : undefined}
              onClick={() => choose({
                action: () => navigate({ url: `/titan/${encodeURIComponent(item.id)}/` })
                  .catch((error: Error) => notify({ text: error.message })),
              })}
            >
              <TitanLabel name={item.name} icon={item.icon} size={ICON_SIZE.control} />
              <WaitingCount count={titanWaiting({ titan: item })} />
            </Chip>
          ))}
        </div>
        <section className="flex flex-col" aria-label={shownTitan ? titanTitle(shownTitan) : 'Titan'}>
          <h3>{shownTitan ? titanTitle(shownTitan) : 'Titan'}</h3>
          <Button variant="menu-choice" onClick={() => choose({ action: showChat })}><span>Chat</span></Button>
        </section>
        <section className="flex flex-col" aria-label="Projects">
          <h3>Projects</h3>
          {columns.map(column => (
            <Button key={column.id} variant="menu-choice" onClick={() => choose({ action: () => revealProject({ id: column.id }) })}>
              <ProjectRowLabel
                title={column.title}
                needsYou={column.needsYou}
                running={column.running}
                cards={column.cards.length}
              />
            </Button>
          ))}
          <Button
            variant="menu-choice"
            className="text-gold"
            disabled={!connected}
            onClick={() => choose({ action: requestProject })}
          >
            <Icon name="plus" size={ICON_SIZE.inline} />
            <span>Add project</span>
          </Button>
        </section>
        <div className="flex flex-none gap-2 border-t border-line pt-2">
          <Button variant="surface" onClick={() => choose({ action: () => setPage({ page: 'memory' }) })}>
            <Icon name="inscribe" size={ICON_SIZE.inline} />
            Memory
          </Button>
        </div>
      </div>
    )
  }

  const toggleChat = () => save({
    patch: { workspace: { chatCollapsed: !view.workspace.chatCollapsed } },
  })

  const renderCard = ({
    column,
    card: item,
    ...family
  }: FamilyCard & { column: ProjectColumnData }) => {
    const openInline = expandedIds.includes(item.id)
    const opened = openInline || modalTask === item.id
    const rootColumn = item.parentId ? taskProjectGroup({
      state,
      card: {
        ...item,
        parentId: undefined,
      },
    }) : undefined
    const pendingTurn = titan.pendingTurns[item.id]
    const statusOverride = pendingTurn ? observedStatus({
      card: item,
      state,
      action: actions[item.id],
      pending: pendingTurn,
    }) : family.status

    return (
      <TitanCard
        key={item.key}
        card={item}
        titanId={navigation.titanId}
        sortScope={`${navigation.titanId}:${column.id}:${item.parentId ?? 'root'}`}
        rootColumn={rootColumn}
        rootScope={rootColumn && `${navigation.titanId}:${rootColumn}:root`}
        statusOverride={statusOverride}
        progress={family.progress}
        hasChildren={family.hasChildren}
        childrenOpen={family.childrenOpen}
        toggleChildren={family.toggleChildren}
        labelColors={state.labelColors}
        doneAfterHours={shared?.doneAfterHours}
        notify={cardActions.notify}
        action={actions[item.id]}
        selected={opened}
        openInline={openInline}
        onEdit={cardActions.onEdit}
        recoverSelection={cardActions.recoverSelection}
        open={cardActions.open}
        command={command}
        connected={connected}
        tabIndex={0}
        chat={opened && (
          <TaskChat
            storageIdentity={titan.storageTitan}
            titanId={navigation.titanId}
            card={item}
            state={state}
            live={titan.taskThreads[item.id]}
            action={actions[item.id]}
            pendingTurn={pendingTurn}
            view={cardView}
            command={command}
            connected={connected}
            notify={notify}
          />
        )}
      >
        {opened && (
          <Detail
            card={item}
            state={state}
            command={command}
            connected={connected}
          />
        )}
      </TitanCard>
    )
  }

  const showWorkspace = (loaded || titan.creating) && page === 'titan'
  const fontSizes = {
    uiFont: `${view.fontSize}px`,
    chatFont: `${view.chatFontSize}px`,
    codeFont: `${view.codeFontSize}px`,
  }
  const chatIdentity = useKept({
    value: shownTitan && {
      name: shownTitan.name,
      icon: shownTitan.icon,
      taken: edits.titans.filter(h => h.id !== shownTitan.id).map(h => h.name),
    },
  })
  const chatActions = useStableActions({
    actions: {
      editTitan: ({
        name,
        icon,
      }: TitanIdentity) => edits.edit({
        id: navigation.titanId,
        name,
        icon,
      }),
      projectRequested: () => setProjectRequest(false),
      openTask: revealTask,
    },
  })

  return (

    <TitanComposerSources
      readOnly={starting}
      state={state}
      command={command}
      connected={connected}
      references={references}
      openTask={revealTask}
      notify={notify}
      otherProjects={otherProjects}
      otherTitans={otherTitans}
    >
      <div
        ref={setLayer}
        className="app titan-workspace group/workspace flex h-full w-max min-w-workspace-frame flex-none snap-start flex-col overflow-clip rounded-workspace border border-line p-2 text-ui leading-normal data-[collapsed=true]:w-14.5 data-[collapsed=true]:min-w-0 max-phone:min-w-screen max-phone:rounded-none max-phone:border-0 max-phone:p-0"
        data-ui-surface="workspace"
        data-titan-workspace={navigation.titanId}
        data-active={active}
        data-page={page}
        data-collapsed={titanFolded}
        data-seq={state.seq}
        data-connected={connected}
        data-starting={starting || undefined}
        style={runtimeStyle(fontSizes)}
      >
        <Panel
          shown={active}
          phone={phone}
          hidden={nav.hidden}
          reveal={nav.toggle}
          titan={shownTitan}
          waiting={titanNeedsYou}
          sheet={navSheet}
          connected={connected}
          offline={offline}
          upgrade={upgrade}
          startUpgrade={startUpgrade}
          page={page}
          navigate={({ page }) => {
            setSettingsQuery(''); setPage({ page })
          }}
          stop={showWorkspace && (
            <PauseControl
              scope={{ titan: true }}
              paused={Boolean(state.pause)}
              command={command}
              connected={connected}
              notify={notify}
              compact
              cards={state.cards}
            />
          )}
          oracle={(
            <ProfileSurface name="oracle" titanId={navigation.titanId}>
              <Oracle
                state={state}
                workspaces={oracleWorkspaces}
                searchCommand={searchCommand}
                cardActions={actions}
                view={view}
                command={command}
                connected={connected}
                titan={oracleTitan}
                projects={shownTitan?.projects ?? []}
                layer={layer}
                save={save}
                notify={notify}
                upgrade={upgrade}
                startUpgrade={startUpgrade}
                openTask={oracleTarget}
                discussTask={({
                  id,
                  titan,
                }) => oracleTarget({
                  id,
                  titan,
                  discuss: true,
                })}
                selectProject={oracleTarget}
                openSettings={openSettings}
                createTask={({ column: group }) => {
                  const projectColumn = columns.find(column => column.id === group)
                  const singleRepository = projectColumn?.repositories.length === 1
                  createTask({
                    group,
                    project: singleRepository ? projectColumn.repositories[0] : undefined,
                  })
                }}
                createColumn={requestProject}
                titans={askTargets}
                send={askTitan}
                openChat={openChat}
              />
            </ProfileSurface>
          )}
        >
          <TitanChips
            titans={edits.titans}
            current={navigation.titanId}
            connected={connected}
            navigate={navigate}
            menu={titanMenu}
            openProject={async ({
              titan,
              path,
            }) => {
              try {
                await oracleTarget({
                  titan,
                  path,
                })
              } catch (error) {
                notify({ text: error instanceof Error ? error.message : String(error) })
              }
            }}
            addProject={async ({ titan }) => {
              try {
                await oracleTarget({
                  titan,
                  addProject: true,
                })
              } catch (error) {
                notify({ text: error instanceof Error ? error.message : String(error) })
              }
            }}
            createTitan={async () => {
              try {
                await titan.createTitan(pickName({
                  taken: edits.titans.map(item => item.name),
                }))
              } catch (error) {
                notify({ text: error instanceof Error ? error.message : String(error) })
              }
            }}
          />
        </Panel>
        {titanFolded && (
          <Button
            className="titan-fold-strip flex h-full w-full items-center justify-start gap-1.5 px-0 py-2 font-brand text-workspace font-bold writing-vertical [&_.titan-label]:max-w-workspace-label"
            aria-label="Unfold Titan"
            onClick={toggleTitan}
          >
            <ProjectCounts needsYou={titanNeedsYou} running={titanRunning} />
            <TitanLabel name={shownTitan?.name ?? ''} icon={shownTitan?.icon} size={ICON_SIZE.heading} />
          </Button>
        )}
        <FoldContent
          as="main"
          open={!titanFolded}
          className="shell flex min-h-0 flex-1 flex-col gap-2 overflow-visible p-0"
          aria-busy={!!loading || !loaded}
          data-titan={navigation.titanId}
          data-provisional={titan.creating || undefined}
        >
          {starting && active && createPortal(
            <StatusMessage viewport role="status">
              {loaded ? 'Starting… Showing last saved data (read-only).' : 'Starting… No saved board is available yet.'}
            </StatusMessage>,
            document.body,
          )}
          {!starting && (loading || !loaded || titan.offline) && (
            <StatusMessage role="status">
              {titan.offline && 'Connection lost. Reconnecting automatically.'}
              {!titan.offline && <>{titan.creating ? 'Creating Titan' : <>Loading {opening ? <TitanLabel name={opening.name} icon={opening.icon} size={ICON_SIZE.inline} /> : 'Titan'}</>}…</>}
            </StatusMessage>
          )}
          {error && <ErrorBanner role="alert">{error} <Button onClick={titan.dismissError}>Dismiss</Button></ErrorBanner>}
          {titan.recovery && (
            <ErrorBanner role="alert">
              {titan.recovery.message}
              {titan.recovery.action === 'retry' && <Button onClick={titan.retryTitan}>{retryLabel}</Button>}
              {titan.recovery.action === 'reload' && <Button onClick={() => location.reload()}>Reload page</Button>}
            </ErrorBanner>
          )}
          {checking && <StatusMessage className="save-checking" role="status">Checking whether your changes were saved. Retrying automatically.</StatusMessage>}
          <PendingStatus
            intents={[
              ...titan.intents,
              ...installationPending,
              ...projectPending,
            ]}
          />
          {showWorkspace && (
            <div className="titan-page flex h-full min-h-0 flex-row gap-2.5 overflow-visible">
              <div data-ui-surface="chat" className={`workspace-chat relative z-1 h-full ${chatFolded ? 'collapsed w-10 flex-none rounded-card border border-line [&>.chat-fold]:inset-x-1.25' : 'flex grow'}`}>
                <IconButton
                  className="chat-fold absolute top-3 right-1.75 z-4 p-1 max-phone:hidden"
                  label={chatFolded ? 'Unfold chat' : 'Fold chat'}
                  onClick={toggleChat}
                  icon={chatFolded ? 'chevron_right' : 'chevron_left'}
                />
                <FoldContent open={!chatFolded} className="chat-content flex h-full grow [&_.titan-head]:pr-12 [&_.titan-title_.titan-label]:truncate [&>.titan-chat]:h-full [&>.titan-chat]:max-h-none [&>.titan-chat]:min-w-75 [&>.titan-chat]:shrink-0 [&>.titan-chat]:rounded-xl [&>.titan-chat]:border [&>.titan-chat]:border-line max-phone:[&>.titan-chat]:min-w-0 max-phone:[&>.titan-chat]:rounded-none max-phone:[&>.titan-chat]:border-0">
                  <ProfileSurface name="chat" titanId={navigation.titanId}>
                    <TitanChat
                      titanId={navigation.titanId}
                      identity={chatIdentity}
                      editTitan={chatActions.editTitan}
                      storageIdentity={titan.storageTitan}
                      projectRequest={projectRequest}
                      projectRequested={chatActions.projectRequested}
                      state={state}
                      liveThread={titanThread}
                      action={actions[TITAN_CARD]}
                      pendingTurn={titan.pendingTurns[TITAN_CARD]}
                      taskActions={actions}
                      queue={titanQueue}
                      command={command}
                      connected={connected}
                      openTask={chatActions.openTask}
                      notify={notify}
                      view={view}
                      save={save}
                      drafts={chatDrafts}
                    />
                  </ProfileSurface>
                </FoldContent>
              </div>

              <TaskReferencesProvider references={references} openTask={revealTask}>
                <div className={`titan-main flex min-h-0 flex-col ${allProjectsFolded && !phone ? 'flex-none' : 'grow'}`}>
                  <div className="work-area relative inline h-full min-h-0 min-w-0 flex-1 overflow-visible">
                    <div className="titan-space flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-visible">
                      <div
                        ref={setKanban}
                        data-sort-surface={`project-columns:${navigation.titanId}`}
                        className="kanban flex h-full min-h-0 flex-1 gap-2.5 overflow-visible p-0"
                        aria-label="Work columns"
                      >
                        <SortGroup id={`project-columns:${navigation.titanId}`} items={columns.map(column => column.id)}>
                          {columns.map(c => {
                            const items = c.cards
                            const expandedWidth = expandedProjectWidths.get(c.id) ?? 0

                            return (
                              <ProjectColumn
                                key={c.id}
                                column={c}
                                pause={(
                                  <ProjectPauseControl
                                    projects={c.repositories}
                                    pauses={state.projectPauses}
                                    command={command}
                                    connected={connected}
                                    notify={notify}
                                  />
                                )}
                                titanId={navigation.titanId}
                                view={view}
                                save={save}
                                expandedWidth={expandedWidth}
                                create={() => createTask({
                                  project: c.repositories.length === 1
                                    ? c.repositories[0] : undefined,
                                  group: c.id,
                                })}
                              >{() => (
                                  <>
                                    {creatingTask?.group === c.id && (
                                      <TaskCreate
                                        titanId={navigation.titanId}
                                        storageIdentity={titan.storageTitan}
                                        key={`${c.id}:${creatingTask.parent ?? ''}`}
                                        {...creatingTask}
                                        group={c.id}
                                        repositories={repositoryOptions.filter(option =>
                                          c.repositories.includes(option.value))}
                                        before={items[0] && {
                                          task: items[0].id,
                                          repositories: c.repositories,
                                        }}
                                        command={command}
                                        connected={connected}
                                        notify={notify}
                                        close={() => setCreatingTask(null)}
                                        recover={({ draft }) => {
                                          const current = taskFormVersion.current
                                                === creatingTask.version

                                          if (current) {
                                            setCreatingTask({
                                              ...creatingTask,
                                              draft,
                                            })
                                          }

                                          const key = `task:${draft.attempt}`
                                          setPageView(view => ({
                                            ...view,
                                            selected: view.selected === key
                                              ? null : view.selected,
                                            expanded: view.expanded.filter(id => id !== key),
                                          }))
                                        }}
                                        submitted={() => {
                                          focusElement({ selector: `[data-titan-workspace="${CSS.escape(navigation.titanId)}"] [data-column-heading="${CSS.escape(c.id)}"]` })
                                          setCreatingTask(null)
                                        }}
                                      />
                                    )}
                                    <SortGroup namespace={`tasks:${navigation.titanId}`} id={`tasks:${navigation.titanId}:${c.id}`} items={items.map(item => item.id)}>
                                      <ProjectTasks
                                        items={items}
                                        render={({ card: item }) => (
                                          <TaskFamily
                                            card={item}
                                            titanId={navigation.titanId}
                                            state={state}
                                            actions={actions}
                                            selected={expandedIds}
                                            preview={preview}
                                            renderCard={({ ...family }) => renderCard({
                                              ...family,
                                              column: c,
                                            })}
                                          />
                                        )}
                                      />
                                    </SortGroup>
                                  </>
                                )}
                              </ProjectColumn>
                            )
                          })}
                        </SortGroup>
                      </div>
                    </div>
                  </div>
                </div>
              </TaskReferencesProvider>
            </div>
          )}
          {active && page === 'settings' && createPortal(
            <div
              className="settings-route fixed inset-x-0 top-topbar-height bottom-0 z-65 flex bg-background [&>.settings-page]:w-full [&>.settings-page]:min-w-0 [&[hidden]]:hidden"
              data-ui-surface="settings"
              data-settings-titan={navigation.titanId}
              hidden={!active || page !== 'settings'}
              style={runtimeStyle(fontSizes)}
            >
              <ProfileSurface name="settings" titanId={navigation.titanId}>
                <SettingsPage
                  titans={navigation.titans}
                  commandFor={titan.commandFor}
                  key={`${navigation.section}:${settingsQuery}`}
                  initialQuery={settingsQuery}
                  accountSetup={accountSetup}
                  hidden={page !== 'settings'}
                  section={navigation.section}
                  openSection={async ({ id }) => {
                    try {
                      await navigatePage({
                        url: sectionUrl({
                          titanId: navigation.titanId,
                          section: id,
                        }),
                      })
                      setSettingsQuery('')
                    } catch (error) {
                      notify({ text: error instanceof Error ? error.message : String(error) })
                    }
                  }}
                  state={state}
                  connected={connected}
                  view={view}
                  save={save}
                  command={command}
                  notify={notify}
                  upgrade={upgrade}
                  startUpgrade={startUpgrade}
                />
              </ProfileSurface>
            </div>,
            document.body,
          )}
          {active && page === 'memory' && createPortal(
            <div
              className="settings-route fixed inset-x-0 top-topbar-height bottom-0 z-65 flex bg-background [&>.settings-page]:w-full [&>.settings-page]:min-w-0"
              style={runtimeStyle(fontSizes)}
            >
              <MemoryPage files={memory} command={command} connected={connected} />
            </div>,
            document.body,
          )}
        </FoldContent>
        {notice && createPortal(
          <StatusNotice role="status">
            <span>{notice.text}</span>
            <IconButton
              label="Dismiss notification"
              onClick={() => setNotice(null)}
              icon="close"
            />
          </StatusNotice>,
          document.body,
        )}
      </div>
    </TitanComposerSources>

  )
}
