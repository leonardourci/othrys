import { activateDisclosure, disclosureValue, useDisclosure } from '#web-shared/ui/disclosure.ts'
import { Schedules, SchedulesButton } from '#web-schedules/window.tsx'
import { openDrawing } from '#web-drawings/open-drawing.ts'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { AboveModalCard } from '#web-shared/ui/modal-card.ts'
import { showTitan } from '#web-titan/titan-in-view.ts'
import { useSessionView, sessionViewKey } from './session-view.ts'
import { useWorkspaceViewport } from './workspace-viewport.tsx'
import { afterTaskLayout, afterSteadyLayout } from '#web-tasks/scroll-task.ts'
import { editsTask } from '#web-tasks/task-view.ts'
import { phoneLayout } from '#web-shared/card-sizing.ts'
import { ProjectTasks } from '#web-tasks/project-tasks.tsx'
import { ProfileSurface } from './profile-surface.tsx'
import { FoldContent } from '#web-shared/ui/fold-content.tsx'
import { StatusNotice, StatusMessage, ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { TITAN_MARK } from '#titan/titan-names.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { taskMention } from '#chat/mentions.ts'
import { patchView, viewFor } from '#preferences/view.ts'
import { pickView } from '#settings/settings.ts'
import type { Card } from '#tasks/model.ts'
import { useStartUpgrade } from '#web-upgrade/start-upgrade.ts'
import { useChatDrafts } from '#web-chat/chat-drafts.ts'
import { useHypnosView } from '#web-hypnos/view.tsx'
import { HypnosRulesWindow } from '#web-hypnos/rules-window.tsx'
import { TitanComposerSources } from '#web-chat/composer-sources.tsx'
import { TitanChat } from '#web-chat/titan-chat.tsx'
import { TitanLabel, type TitanIdentity } from '#web-titan/titan-title.tsx'
import { storageKey } from '#web-chat/outbox.ts'
import { Oracle } from '#web-oracle/oracle.tsx'
import { helperForEveryTitan } from '#web-accounts/save-helper.ts'
import { ProjectPauseControl, StopEverythingButton, StopEverythingRow, useStopEverything } from '#web-pauses/pause-control.tsx'
import { workspaceSearch } from '#web-oracle/workspaces.ts'
import { focusElement } from '#web-shared/ui/focus.ts'
import { useSaveView } from '#web-preferences/save-view.ts'
import { useViewTheme } from '#web-preferences/view-theme.ts'
import { useProjectIntents } from '#web-projects/project-resource.ts'
import { AddProjectWindow } from '#web-projects/add-project-window.tsx'
import type { useSettingsPage } from '#web-settings/app-settings.tsx'
import { useSharedSettings } from '#web-settings/shared-settings.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { PendingStatus } from '#web-shared/ui/pending-status.tsx'
import { useKept,useStableActions } from '#web-shared/stable.ts'
import { KeepWhileCovered } from '#web-shared/covered.tsx'
import { useScrollingClass } from '#web-shared/use-scrolling-class.ts'
import { timeUIFlow, finishAfterPaint } from './ui-metrics.ts'
import { TitanCard } from '#web-tasks/card.tsx'
import { ProjectCounts, ProjectRowLabel } from '#web-tasks/project-counts.tsx'
import { RowsPanel } from '#web-tasks/rows-panel.tsx'
import { ProjectRow, ProjectRows } from '#web-tasks/project-row.tsx'
import { TaskChat } from '#web-tasks/task-chat.tsx'
import { TaskFamily, type FamilyCard } from '#web-tasks/task-family.tsx'
import { projectColumns, ideasDestination, taskRollup, taskSortScope, IDEAS_COLUMN, type ProjectColumnData } from '#web-tasks/project-view.ts'
import { pinnedFirst, taskProjectGroup } from '#tasks/order.ts'
import { Detail } from '#web-tasks/detail.tsx'
import { observedStatus } from '#web-tasks/observed-status.ts'
import { TaskCreate } from '#web-tasks/task-create.tsx'
import { useTaskNavigation } from '#web-tasks/task-navigation.ts'
import { FloatingCards, useBackClosesCard, useFloatingPlaces } from '#web-tasks/floating-cards.tsx'
import { TaskReferencesProvider } from '#web-tasks/task-reference.tsx'
import { useTaskReferences } from '#web-tasks/task-references.ts'
import { useCallback,useDeferredValue,useEffect,useLayoutEffect,useMemo,useRef,useState } from 'react'
import { useTitan } from '#web-connection/connection.ts'
import { useTitanEdits } from '#web-titan/titan-edits.ts'
import { SortGroup, movedOrder, type SortMove } from '#web-shared/ui/sortable.tsx'
import { TitanBar, titanWaiting } from '#web-titan/titan-bar.tsx'
import { OtherTitanMenu } from '#web-titan/titan-menu.tsx'
import { shortcutLabel } from '#web-shared/shortcuts.ts'
import { SortableMenuItem } from '#web-shared/ui/sortable-chip.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { NewTitanMenu } from '#web-titan/new-titan.tsx'
import { useNavHidden } from './nav-visibility.ts'
import { onWorkspaceTarget, openWorkspaceTarget, type WorkspaceTarget } from './workspace-target.ts'
import { WaitingCount } from '#web-shared/ui/waiting-count.tsx'
import { Panel } from './panel.tsx'
import { titanViews,openingView,restoreView,usePersistView } from './restore.ts'
import { titanTitle } from './view.ts'
import { WhatsNew } from '#web-changelog/whats-new.tsx'
import { askForUpgradeCheck } from '#web-upgrade/check-upgrade.ts'

const NAV_SHORTCUT_LABEL = shortcutLabel({ id: 'hide-nav' })

export function TitanView({
  titan,
  active,
  covered,
  edits,
  preview,
  navigatePage,
  settings,
}: {
  titan: Omit<ReturnType<typeof useTitan>, 'select'>
  navigatePage: ReturnType<typeof useTitan>['navigate']
  active: boolean
  covered: boolean
  edits: ReturnType<typeof useTitanEdits>
  preview: SortMove | null
  settings: Pick<ReturnType<typeof useSettingsPage>, 'open' | 'openSection' | 'close' | 'search'>
}) {
  const hypnosView = useHypnosView()
  const skyShown = active && hypnosView.shown
  const {
    state,
    command,
    connected,
    starting,
    startWaitsFor,
    offline,
    titanThread,
    titanQueue,
    upgrade,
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
        const frame = requestAnimationFrame(() => layer?.querySelector<HTMLElement>('.titan-chat .composer .composer-text')?.focus())

        return () => cancelAnimationFrame(frame)
      }
    },
    [titan.viewKey],
  )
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
  ] = useState(() => openingView({ restored }))
  const {
    expanded,
    revealed,
  } = pageView
  const page = navigation.page

  const setPage = ({ page }: { page: string }) => {
    hypnosView.close()

    if (page === navigation.page) {
      return
    }

    const suffix = page === 'titan' ? '' : `${page}/`
    navigatePage({ url: `/titan/${encodeURIComponent(navigation.titanId)}/${suffix}` })
      .catch((error: Error) => notify({ text: error.message }))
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
    ,
    closeProjectRequest,
    showProjectRequest,
  ] = useDisclosure({ initial: active && new URLSearchParams(location.search).has('add-project') })

  const [
    addsProject,
    toggleAddsProject,
    closeAddsProject,
  ] = useDisclosure({ initial: false })
  const [
    schedulesShown,
    toggleSchedulesShown,
    closeSchedulesShown,
    showSchedules,
  ] = useDisclosure({ initial: false })

  const openPage = ({ page: nextPage }: { page: 'titan' | 'settings' }) => {
    if (nextPage === 'settings') {
      settings.open()
    } else if (page === 'settings' && nextPage === 'titan') {
      settings.close()
    } else {
      setPage({ page: nextPage })
    }
  }

  const [
    layer,
    setLayer,
  ] = useState<HTMLDivElement | null>(null)

  useLayoutEffect(
    () => {
      const messages = layer?.querySelector<HTMLElement>('.titan-chat .chat-messages')

      if (active && messages) {
        messages.scrollTop = messages.scrollHeight
      }
    },
    [
      active,
      layer,
    ],
  )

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
  const viewport = useWorkspaceViewport()
  const phone = phoneLayout({ width: viewport.width })
  const [
    rowList,
    setRowList,
  ] = useState<HTMLDivElement | null>(null)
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
    used,
    typed,
  } = useTaskNavigation({
    state,
    titanId: navigation.titanId,
    command,
    connected,
    notify,
    opening: () => {
      hypnosView.close()
      cancelProjectReveal()
    },
    view: {
      ...pageView,
      page: 'titan',
    },
    setView: setPageView,
    places: useFloatingPlaces({
      rows: rowList,
      width: viewport.width,
      phone,
    }),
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
  const touch = useTouch()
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

  const startUpgrade = useStartUpgrade({
    command,
    notify,
  })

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

  const [
    newTask,
    setNewTask,
  ] = useState<string | null>(null)
  const newCard = newTask === null ? undefined : state.keys[`task:${newTask}`]
  useLayoutEffect(
    () => {
      const element = newCard && rowList?.querySelector(`[data-task="${CSS.escape(newCard)}"]`)

      if (element) {
        element.scrollIntoView({ block: 'nearest' })
        setNewTask(null)
      }
    },
    [
      newCard,
      rowList,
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
    setCreatingTask({
      identity: crypto.randomUUID(),
      project,
      group,
      version: taskFormVersion.current,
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
      cards: pinnedFirst({
        cards: movedOrder({
          items: column.cards,
          ...preview,
          key: ({ item }) => item.id,
        }),
      }),
    })) : orderedColumns
  const titanFolded = view.workspace.collapsed && !phone && !skyShown
  const chatFolded = view.workspace.chatCollapsed && !phone && !skyShown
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

      if (!columnRequest || !requestedColumnId || !rowList) {
        return
      }

      const target = rowList.querySelector<HTMLElement>(`[data-column="${CSS.escape(requestedColumnId)}"]`)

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

        if (phone) {
          rowList.scrollIntoView({
            inline: 'start',
            block: 'nearest',
            behavior: 'instant',
          })
        }

        target.scrollIntoView({
          block: 'start',
          inline: 'nearest',
          behavior: 'instant',
        })

        setColumnRequest(current => current?.key === columnRequest.key ? null : current)
      }

      reveal()

      return () => controller.abort()
    },
    [
      active,
      rowList,
      columnRequest,
      requestedColumnId,
      phone,
    ],
  )

  const unfoldChat = () => {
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
  }

  const requestProject = () => {
    unfoldChat()
    setPage({ page: 'titan' })
    showProjectRequest()
  }

  const closeCard = ({ id }: { id: string }) => {
    const finish = timeUIFlow({
      surface: 'workspace',
      titanId: navigation.titanId,
      action: 'card.close',
    })
    close({ id })
    finishAfterPaint({ finish })
  }

  const discussTask = ({ card }: { card: Card }) => {
    void save({ patch: { workspace: { chatCollapsed: false } } })
    chatDrafts.setDraft({
      text: `${chatDrafts.read().text}\nFor ${taskMention({
        id: card.id,
        title: card.title,
      })}: `.trimStart(),
    })
    requestAnimationFrame(() => layer?.querySelector<HTMLElement>('.titan-chat .composer .composer-text')?.focus())
  }

  // Stable callbacks let unchanged cards retain their memoized render.
  const cardActions = useStableActions({
    actions: {
      notify,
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
      }: {
        id: string
        pointer?: boolean
        focusPanel?: boolean
      }) => {
        return activateDisclosure({
          open: expandedIds.includes(id),
          hide: () => {
            closeCard({ id })

            return Promise.resolve(false)
          },
          show: () => {
            const finish = timeUIFlow({
              surface: 'workspace',
              titanId: navigation.titanId,
              action: 'card.open',
            })
            const opened = open({
              id,
              pointer,
              focusPanel,
            })
            finishAfterPaint({ finish })

            return opened
          },
        })
      },
    },
  })
  useBackClosesCard({
    id: phone && active ? expandedIds.at(-1) ?? null : null,
    close: closeCard,
  })
  const floatActions = useStableActions({
    actions: {
      closeLast: () => {
        const last = selected && expandedIds.includes(selected) ? selected : expandedIds.at(-1)

        if (last) {
          closeCard({ id: last })
        }
      },
      used,
      typed,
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

  const revealProject = ({ id }: { id: string }) => {
    hypnosView.close()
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

  const stopUsingCard = () => setPageView(view => ({
    ...view,
    selected: null,
  }))

  useEffect(() => onWorkspaceTarget({
    receive: ({ target }) => {
      if (target.titan !== navigation.titanId) {
        return
      }

      hypnosView.close()

      if (target.addProject) {
        requestProject()
      }

      if (target.path) {
        selectProject({ path: target.path })
      }

      if (target.chat) {
        stopUsingCard()
        showChat()
      }

      if (target.id) {
        if (target.discuss) {
          discussTaskById({ id: target.id })
        } else {
          revealTask({ id: target.id })
        }
      }
    },
  }))

  const oracleTarget = ({
    titan: destination = navigation.titanId,
    ...target
  }: Partial<WorkspaceTarget>) => openWorkspaceTarget({
    navigate,
    target: {
      ...target,
      titan: destination,
    },
  })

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

  const toggleTitan = () => {
    save({
      patch: {
        workspace: {
          collapsed: disclosureValue({
            current: view.workspace.collapsed,
            opened: true,
            closed: false,
          }),
        },
      },
    })
    requestAnimationFrame(() => layer && showTitan({ titan: layer }))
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

  const selectTitan = ({ titan: id }: { titan: string }) => {
    if (hypnosView.summary && id !== navigation.titanId) {
      hypnosView.openSummary({
        titanId: id,
        period: hypnosView.summary,
      })
    } else {
      void openChat({ id })
    }
  }

  const showChat = () => {
    unfoldChat()
    setPage({ page: 'titan' })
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
        <ProjectRowLabel
          title={column.title}
          needsYou={column.needsYou}
          running={column.running}
          cards={column.cards.length}
        />
      </SortableMenuItem>
    )
  }

  const openCardRows = new Set(expandedIds.flatMap(id => {
    const card = state.cards[id]

    return card ? [
      taskProjectGroup({
        state,
        card,
      }),
    ] : []
  }))

  const hideLabel = touch ? 'Hide the nav' : `Hide the nav (${NAV_SHORTCUT_LABEL})`
  const hideText = touch ? 'Hide' : `Hide ${NAV_SHORTCUT_LABEL}`
  const pinnedColumns = columns.filter(column => column.id === IDEAS_COLUMN)
  const sortableColumns = columns.filter(column => column.id !== IDEAS_COLUMN)
  const titanMenu = (
    <>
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
          aria-label={hideLabel}
          onClick={nav.toggle}
        >
          <Icon name="chevron_up" />
          {hideText}
        </Button>
      </div>
    </>
  )

  const openProject = async ({
    titan: id,
    path,
  }: {
    titan: string
    path: string
  }) => {
    try {
      await oracleTarget({
        titan: id,
        path,
      })
    } catch (error) {
      notify({ text: error instanceof Error ? error.message : String(error) })
    }
  }

  const addProjectTo = async ({ titan: id }: { titan: string }) => {
    try {
      await oracleTarget({
        titan: id,
        addProject: true,
      })
    } catch (error) {
      notify({ text: error instanceof Error ? error.message : String(error) })
    }
  }

  const navSheet = ({ close }: { close(): void }) => {
    const choose = ({ action }: { action(): void }) => {
      close()
      action()
    }

    return (
      <div className="nav-sheet flex min-h-0 flex-col gap-2 overflow-auto p-3 [&_h3]:px-1.75 [&_h3]:pt-2 [&_h3]:text-meta [&_h3]:tracking-eyebrow [&_h3]:text-muted [&_h3]:uppercase">
        <div className="flex flex-none flex-wrap gap-1.5 pb-1">
          {edits.titans.map(item => (
            <Button
              key={item.id}
              // eslint-disable-next-line no-restricted-syntax -- The phone's main navigation: a full-size button.
              className="min-h-11 min-w-11 flex-none gap-1.75 rounded-full border-line px-2 py-1 text-inherit-size whitespace-nowrap aria-[current=page]:border-gold-line aria-[current=page]:bg-gold-wash"
              aria-current={page !== 'settings' && item.id === navigation.titanId ? 'page' : undefined}
              onClick={() => choose({
                action: () => selectTitan({ titan: item.id }),
              })}
            >
              <TitanLabel name={item.name} icon={item.icon} size={ICON_SIZE.control} />
              <WaitingCount count={titanWaiting({ titan: item })} />
            </Button>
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
        {phone && canStop && (
          <div className="flex flex-none border-t border-line pt-2">
            <StopEverythingRow
              {...stopEverything}
              ask={() => choose({ action: stopEverything.ask })}
              connected={connected}
            />
          </div>
        )}
      </div>
    )
  }

  const toggleChat = () => save({
    patch: {
      workspace: {
        chatCollapsed: disclosureValue({
          current: view.workspace.chatCollapsed,
          opened: true,
          closed: false,
        }),
      },
    },
  })

  const pendingStatus = ({ card }: { card: Card }) => {
    const pending = titan.pendingTurns[card.id]

    return pending && observedStatus({
      card,
      state,
      action: actions[card.id],
      pending,
    })
  }

  const statusOf = ({ card }: { card: Card }) => pendingStatus({ card }) ?? taskRollup({
    state,
    card,
    actions,
  }).status

  const renderCard = ({
    column,
    card: item,
    ...family
  }: FamilyCard & { column: ProjectColumnData }) => {
    const opened = expandedIds.includes(item.id)
    const rootColumn = item.parentId ? taskProjectGroup({
      state,
      card: {
        ...item,
        parentId: undefined,
      },
    }) : undefined
    const pendingTurn = titan.pendingTurns[item.id]
    const statusOverride = pendingStatus({ card: item }) ?? family.status

    return (
      <TitanCard
        key={item.key}
        card={item}
        titanId={navigation.titanId}
        sortScope={taskSortScope({
          titanId: navigation.titanId,
          column: column.id,
          parent: item.parentId,
        })}
        rootColumn={rootColumn}
        rootScope={rootColumn && taskSortScope({
          titanId: navigation.titanId,
          column: rootColumn,
        })}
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

  const ready = loaded || titan.creating
  const preparedWhenQuiet = useDeferredValue(
    ready,
    false,
  )
  const inView = active && !covered

  const holdsOpenForm = () => creatingTask !== null || editsTask({
    titanId: navigation.titanId,
    tasks: Object.keys(state.cards),
  })

  const [
    drawn,
    setDrawn,
  ] = useState(false)
  // A click elsewhere saves an open form, so the form has to stand there before the first click.
  const workspaceReady = ready && (drawn || inView || preparedWhenQuiet || holdsOpenForm())

  if (workspaceReady && !drawn) {
    setDrawn(true)
  }

  const paused = Boolean(state.pause)
  const canStop = inView && ready
  const {
    question: stopQuestion,
    ...stopEverything
  } = useStopEverything({
    paused,
    cards: state.cards,
    command,
    available: canStop && connected,
    notify,
  })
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
      showChat,
      editTitan: ({
        name,
        icon,
      }: TitanIdentity) => edits.edit({
        id: navigation.titanId,
        name,
        icon,
      }),
      projectRequested: closeProjectRequest,
      openTask: ({ id }: { id: string }) => {
        openDrawing({
          titanId: navigation.titanId,
          task: id,
        })
        void revealTask({ id })
      },
    },
  })

  const savedMessage = loaded ? 'Starting… Showing last saved data (read-only).' : 'Starting… No saved board is available yet.'
  const startingMessage = startWaitsFor ? `Starting… Waiting for ${startWaitsFor}.` : savedMessage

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
        className={`app titan-workspace group/workspace flex h-full flex-none snap-start flex-col overflow-clip border-line text-ui leading-normal data-[collapsed=true]:w-10 data-[collapsed=true]:min-w-0 data-[collapsed=true]:border-r max-phone:w-max max-phone:max-w-none max-phone:min-w-screen max-phone:data-[active=false]:invisible max-phone:data-[active=false]:absolute max-phone:data-[active=false]:left-0 ${workspaceReady ? 'w-max max-w-screen' : 'w-screen'}`}
        data-hypnos-view={skyShown || undefined}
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
          hidden={skyShown ? false : nav.hidden}
          reveal={nav.toggle}
          titan={shownTitan}
          waiting={titanNeedsYou}
          sheet={navSheet}
          schedules={<SchedulesButton open={toggleSchedulesShown} />}
          news={(
            <WhatsNew
              status={upgrade}
              upgrade={startUpgrade}
              checkUpgrade={() => askForUpgradeCheck({ command })}
              seen={shared?.whatsNewSeen}
              markSeen={({ seen }) => void save({ patch: { whatsNewSeen: seen } })}
            />
          )}
          page={page}
          navigate={openPage}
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
                saveHelper={helperForEveryTitan({
                  titanIds: navigation.titans.map(item => item.id),
                  commandFor: titan.commandFor,
                  notify,
                })}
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
                openSettings={settings.search}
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
          bar={({ navigation: navigationSheet }) => (
            <TitanBar
              surface={navigation.titanId}
              menu={({ titan: item }) => item.id === navigation.titanId ? titanMenu : (
                <OtherTitanMenu
                  titan={item}
                  connected={connected}
                  openProject={openProject}
                  addProject={addProjectTo}
                />
              )}
              rename={({
                titan: id,
                name,
                icon,
              }) => edits.edit({
                id,
                name,
                icon,
              })}
              titans={edits.titans}
              selected={page === 'settings' ? undefined : navigation.titanId}
              navigation={navigationSheet}
              open={selectTitan}
              stop={!phone && canStop && (
                <StopEverythingButton {...stopEverything} paused={paused} connected={connected} />
              )}
              stopped={phone && paused}
              create={(
                <NewTitanMenu
                  titans={edits.titans}
                  connected={connected}
                  command={command}
                  createTitan={titan.createTitan}
                  notify={notify}
                />
              )}
            />
          )}
        />
        <Schedules
          titanId={navigation.titanId}
          commandFor={titan.commandFor}
          connected={connected}
          active={active && !covered}
          shown={schedulesShown}
          show={showSchedules}
          hide={closeSchedulesShown}
          projects={state.projects}
          titans={navigation.titans}
          workspaces={titan.workspaces}
          openTask={oracleTarget}
          openChat={({ id }) => oracleTarget({
            titan: id,
            chat: true,
          })}
        />
        {stopQuestion}
        {addsProject && (
          <AddProjectWindow
            attached={(state.projects ?? []).filter(project => !project.detached)
              .map(project => project.path)}
            command={command}
            connected={connected}
            notify={notify}
            close={closeAddsProject}
          />
        )}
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
          className="shell flex min-h-0 flex-1 flex-col gap-2 overflow-visible p-0 [&>.error-banner]:mx-2 [&>.error-banner]:mt-2 max-phone:[&>.error-banner]:m-0"
          aria-busy={!!loading || !loaded}
          data-titan={navigation.titanId}
          data-provisional={titan.creating || undefined}
        >
          {(starting || offline) && active && (
            <AboveModalCard>
              <StatusMessage viewport role="status">
                {starting ? startingMessage : 'Connection lost. Reconnecting automatically.'}
              </StatusMessage>
            </AboveModalCard>
          )}
          <div className="contents max-phone:sticky max-phone:left-0 max-phone:flex max-phone:w-screen max-phone:flex-col max-phone:gap-2 max-phone:empty:hidden">
            {!starting && !loaded && !offline && (
              <StatusMessage role="status">
                {titan.creating ? 'Creating Titan' : <>Loading {opening ? <TitanLabel name={opening.name} icon={opening.icon} size={ICON_SIZE.inline} /> : 'Titan'}</>}…
              </StatusMessage>
            )}
            {error && <ErrorBanner role="alert">{error}<Button onClick={titan.dismissError}>Dismiss</Button></ErrorBanner>}
            {titan.recovery && (
              <ErrorBanner role="alert">
                {titan.recovery.message}
                {titan.recovery.action === 'retry' && <Button onClick={titan.retryTitan}>{retryLabel}</Button>}
                {titan.recovery.action === 'reload' && <Button onClick={() => location.reload()}>Reload page</Button>}
              </ErrorBanner>
            )}
            {checking && <StatusMessage className="save-checking" role="status">Checking whether your changes were saved. Retrying automatically.</StatusMessage>}
          </div>
          <PendingStatus
            intents={[
              ...titan.intents,
              ...projectPending,
            ]}
          />
          {workspaceReady && (
            <KeepWhileCovered covered={covered}>
              <div className="titan-page flex h-full min-h-0 flex-row overflow-visible">
                <div data-ui-surface="chat" className={`workspace-chat relative z-1 h-full border-r border-line max-phone:border-r-0 ${chatFolded ? 'collapsed w-10 flex-none [&>.chat-fold]:inset-x-1.25' : 'flex min-w-0 max-phone:flex-none'}`}>
                  <IconButton
                    className="chat-fold absolute top-3 right-1.75 z-4 p-1 max-phone:hidden"
                    label={chatFolded ? 'Unfold chat' : 'Fold chat'}
                    onClick={toggleChat}
                    icon={chatFolded ? 'chevron_right' : 'chevron_left'}
                  />
                  <FoldContent open={!chatFolded} className="chat-content flex h-full min-w-0 grow [&_.titan-head]:pr-12 [&_.titan-title_.titan-label]:truncate [&>.titan-chat]:h-full [&>.titan-chat]:max-h-none [&>.titan-chat]:min-w-75 max-phone:[&>.titan-chat]:min-w-0">
                    <ProfileSurface name="chat" titanId={navigation.titanId}>
                      <TitanChat
                        titanId={navigation.titanId}
                        identity={chatIdentity}
                        editTitan={chatActions.editTitan}
                        storageIdentity={titan.storageTitan}
                        projectRequest={projectRequest}
                        projectRequested={chatActions.projectRequested}
                        hasProject={edits.titans.some(({ projects }) => projects.length > 0)}
                        state={state}
                        liveThread={titanThread}
                        action={actions[TITAN_CARD]}
                        pendingTurn={titan.pendingTurns[TITAN_CARD]}
                        taskActions={actions}
                        queue={titanQueue}
                        command={command}
                        connected={connected}
                        openTask={chatActions.openTask}
                        showChat={chatActions.showChat}
                        notify={notify}
                        view={view}
                        save={save}
                        drafts={chatDrafts}
                      />
                    </ProfileSurface>
                  </FoldContent>
                </div>

                <TaskReferencesProvider references={references} openTask={revealTask}>
                  <RowsPanel view={view} save={save}>
                    <FloatingCards
                      shown={active || !phone}
                      active={active}
                      lastUsed={selected}
                      closeLast={floatActions.closeLast}
                      used={floatActions.used}
                      typed={floatActions.typed}
                    >
                      <ProjectRows titanId={navigation.titanId} listRef={setRowList}>
                        <SortGroup id={`project-rows:${navigation.titanId}`} items={columns.map(column => column.id)}>
                          {columns.map(c => {
                            return (
                              <ProjectRow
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
                                state={state}
                                openTasks={expandedIds}
                                statusOf={statusOf}
                                view={view}
                                save={save}
                                holdsOpenCard={openCardRows.has(c.id)}
                                dropProject={ideasDestination({
                                  state,
                                  column: c.id,
                                })}
                                create={() => createTask({
                                  project: c.repositories.length === 1
                                    ? c.repositories[0] : undefined,
                                  group: c.id,
                                })}
                              >{({
                                  tasks: {
                                    onBoard,
                                    offBoard,
                                    showsOffBoard,
                                    foundInside,
                                  },
                                  clearFilter,
                                }) => (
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
                                        command={command}
                                        connected={connected}
                                        notify={notify}
                                        close={() => setCreatingTask(null)}
                                        savedCard={({ attempt }) => state.cards[state.keys[`task:${attempt}`] ?? '']}
                                        reopen={({ attempt }) => {
                                          const current = taskFormVersion.current
                                                  === creatingTask.version

                                          if (current) {
                                            setCreatingTask(creatingTask)
                                          }

                                          const key = `task:${attempt}`
                                          setPageView(view => ({
                                            ...view,
                                            selected: view.selected === key
                                              ? null : view.selected,
                                            expanded: view.expanded.filter(id => id !== key),
                                          }))
                                        }}
                                        submitted={({
                                          away,
                                          attempt,
                                        }) => {
                                          clearFilter()

                                          if (!away) {
                                            setNewTask(attempt)
                                            focusElement({ selector: `[data-titan-workspace="${CSS.escape(navigation.titanId)}"] [data-column-heading="${CSS.escape(c.id)}"]` })
                                          }

                                          setCreatingTask(null)
                                        }}
                                      />
                                    )}
                                    <SortGroup namespace={`tasks:${navigation.titanId}`} id={`tasks:${navigation.titanId}:${c.id}`} items={onBoard.map(item => item.id)}>
                                      <ProjectTasks
                                        titanId={navigation.titanId}
                                        column={c.id}
                                        onBoard={onBoard}
                                        offBoard={offBoard}
                                        openTasks={expandedIds}
                                        render={({ card: item }) => (
                                          <TaskFamily
                                            card={item}
                                            titanId={navigation.titanId}
                                            state={state}
                                            actions={actions}
                                            selected={expandedIds}
                                            preview={preview}
                                            showsOffBoard={showsOffBoard}
                                            foundInside={foundInside.has(item.id)}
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
                              </ProjectRow>
                            )
                          })}
                        </SortGroup>
                        <div role="listitem">
                          <Button className="mx-1 min-h-10 px-1.5 font-medium text-gold" disabled={!connected} onClick={toggleAddsProject}>
                            <Icon name="plus" size={ICON_SIZE.inline} />
                            Add project
                          </Button>
                        </div>
                      </ProjectRows>
                    </FloatingCards>
                  </RowsPanel>
                </TaskReferencesProvider>
              </div>
            </KeepWhileCovered>
          )}
        </FoldContent>
        {notice && (
          <AboveModalCard>
            <StatusNotice role="status">
              <span>{notice.text}</span>
              <IconButton
                label="Dismiss notification"
                onClick={() => setNotice(null)}
                icon="close"
              />
            </StatusNotice>
          </AboveModalCard>
        )}
      </div>
      <HypnosRulesWindow connection={titan} titanId={navigation.titanId} />
    </TitanComposerSources>

  )
}
