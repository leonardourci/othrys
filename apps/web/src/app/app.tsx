import { HypnosViewContext, useHypnosPresentation } from '#web-hypnos/view.tsx'
import { useSkyAppearance } from '#web-hypnos/sky-appearance.tsx'
import { revealSkyComposer } from '#web-hypnos/sky-composer.tsx'
import { useNotifications } from '#web-notifications/use-notifications.ts'
import { DocumentWindow } from '#web-memory/document-window.tsx'
import { UsageWindow } from '#web-accounts/usage-window.tsx'
import { AnyTaskContext } from '#web-computer/open-computer.ts'
import type { TaskAction } from '#computer/task-actions.ts'
import { openTaskFamily } from '#web-tasks/task-view.ts'
import { openWorkspaceTarget } from './workspace-target.ts'
import { WorkspaceViewport } from './workspace-viewport.tsx'
import { useMotionDuration, MOTION_EASING } from '#web-shared/motion.ts'
import { NewerVersionNotice } from '#web-shared/ui/newer-version-notice.tsx'
import { StatusNotice } from '#web-shared/ui/status-message.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { SortableWorkspace, SortGroup, movedOrder, type SortMove } from '#web-shared/ui/sortable.tsx'
import { motion, MotionConfig } from 'motion/react'
import { afterSteadyLayout } from '#web-tasks/scroll-task.ts'
import { ideasDestination, projectColumns } from '#web-tasks/project-view.ts'
import { finishAfterPaint, timeUIFlow } from './ui-metrics.ts'
import { showTitan, titanInView } from '#web-titan/titan-in-view.ts'
import { shownTasks, taskProjectGroup } from '#tasks/order.ts'
import { liveTask } from '#tasks/select.ts'
import { useTitan } from '#web-connection/connection.ts'
import { AppSettings, useSettingsPage } from '#web-settings/app-settings.tsx'
import { useSharedSettings } from '#web-settings/shared-settings.ts'
import { useTitanEdits } from '#web-titan/titan-edits.ts'
import { placements } from '#web-titan/titan-order.ts'
import { ProfileSurface } from './profile-surface.tsx'
import { TitanView } from './workspace.tsx'
import { LinkTitanContext } from '#web-tasks/card-links.tsx'
import { useComposerShortcut } from '#web-chat/composer-shortcut.ts'
import { useUpgradeCheckOnReturn } from '#web-upgrade/check-upgrade.ts'
import { phoneLayout } from '#web-shared/card-sizing.ts'
import { useKept, useStableActions } from '#web-shared/stable.ts'

type WorkspaceConnection = Pick<ReturnType<typeof useTitan>,
  'workspaces' | 'commandFor' | 'createTitan' | 'retryTitan' | 'dismissError'>

const WorkspaceInstance = memo(function WorkspaceInstance({
  titan,
  workspace,
  navigate,
  ...props
}: Omit<ComponentProps<typeof TitanView>, 'titan'> & {
  titan: WorkspaceConnection
  workspace: ReturnType<typeof useTitan>['workspaces'][number]
  navigate: ReturnType<typeof useTitan>['navigate']
}) {
  return (
    <LinkTitanContext value={workspace.navigation.titanId}>
      <TitanView
        {...props}
        titan={{
          ...titan,
          ...workspace,
          navigate,
          command: titan.commandFor({id: workspace.navigation.titanId}),
        }}
      />
    </LinkTitanContext>
  )
})

export function App() {
  const duration = useMotionDuration()
  const titan = useTitan()
  const workspaceConnection = useMemo(
    () => ({
      workspaces: titan.workspaces,
      commandFor: titan.commandFor,
      createTitan: titan.createTitan,
      retryTitan: titan.retryTitan,
      dismissError: titan.dismissError,
    }),
    [
      titan.workspaces,
      titan.commandFor,
      titan.createTitan,
      titan.retryTitan,
      titan.dismissError,
    ],
  )
  const editActions = useStableActions({ actions: { command: titan.command } })

  const current = titan.navigation.titanId
  const covered = titan.navigation.page !== 'titan'
  useComposerShortcut({
    titanId: current,
    reveal: revealSkyComposer,
  })
  useUpgradeCheckOnReturn({ command: editActions.command })
  const axis = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const anchor = useRef<() => void>(undefined)
  const alignment = useRef<AbortController | null>(null)
  const ownerAxisScroll = useRef(false)
  const press = useRef<{
    x: number
    y: number
  } | null>(null)
  useEffect(
    () => () => alignment.current?.abort(),
    [],
  )
  const [
    preview,
    setPreview,
  ] = useState<SortMove | null>(null)
  const [
    rootError,
    setRootError,
  ] = useState('')
  const rootNotify = useCallback(
    ({ text }: { text: string }) => setRootError(text),
    [],
  )
  const hypnos = useHypnosPresentation({
    connection: titan,
    notify: rootNotify,
  })
  useSkyAppearance({
    active: hypnos.enabled,
    appearance: hypnos.appearance,
  })
  const navigatePage = useCallback<ReturnType<typeof useTitan>['navigate']>(
    ({
      url,
      replace,
    }) => {
      hypnos.close()

      return titan.navigate({
        url,
        replace,
      })
    },
    [
      hypnos.close,
      titan.navigate,
    ],
  )
  useNotifications({
    connection: {
      ...titan,
      navigate: navigatePage,
    },
    notify: rootNotify,
  })
  const settingsPage = useSettingsPage({
    titan,
    notify: rootNotify,
  })
  const settings = useStableActions({
    actions: {
      open: settingsPage.open,
      openSection: settingsPage.openSection,
      close: settingsPage.close,
      search: settingsPage.search,
    },
  })
  const hiddenTitans = useSharedSettings()?.hiddenTitans
  const visibleOrCurrent = useCallback(
    ({ id }: { id: string }) => id === current || !hiddenTitans?.includes(id),
    [
      current,
      hiddenTitans,
    ],
  )
  const shownTitans = useKept({
    value: titan.navigation.titans.filter(item => visibleOrCurrent({ id: item.id })),
  })
  const edits = useTitanEdits({
    titans: shownTitans,
    command: editActions.command,
    notify: rootNotify,
  })
  const orderedTitans = preview?.kind === 'titan' ? movedOrder({
    items: edits.titans,
    ...preview,
    key: ({ item }) => item.id,
  }) : edits.titans
  const shownEdits = useMemo(
    () => ({
      ...edits,
      titans: orderedTitans,
    }),
    [
      edits,
      orderedTitans,
    ],
  )
  const visibleWorkspaces = titan.workspaces.filter(item =>
    visibleOrCurrent({ id: item.navigation.titanId }))
  const workspaces = visibleWorkspaces.sort((
    a,
    b,
  ) =>
    orderedTitans.findIndex(item => item.id === a.navigation.titanId)
    - orderedTitans.findIndex(item => item.id === b.navigation.titanId))

  const drop = ({ preview }: { preview: SortMove }) => {
    const commit = async () => {
      if (preview.kind === 'titan') {
        const index = movedOrder({
          items: edits.titans,
          ...preview,
          key: ({ item }) => item.id,
        }).findIndex(item => item.id === preview.id)

        for (const placement of placements({
          titans: edits.titans,
          id: preview.id,
          index,
        })) {
          await edits.move(placement)
        }

        return
      }

      const workspace = titan.workspaces.find(item => item.navigation.titanId === preview.titan)

      if (!workspace) {
        return
      }

      const command = titan.commandFor({ id: preview.titan })
      const event = crypto.randomUUID()

      if (preview.kind === 'project') {
        const finish = timeUIFlow({
          surface: 'sortable',
          titanId: preview.titan,
          action: 'row.drop',
        })
        const columns = projectColumns({
          state: workspace.state,
          cards: Object.values(workspace.state.cards),
          actions: workspace.actions,
          order: workspace.state.view?.workspace?.projectOrder ?? [],
        })
        const ordered = movedOrder({
          items: columns,
          ...preview,
          key: ({ item }) => item.id,
        })
        const saving = command({
          name: 'view',
          args: [
            'set',
            '--json',
            JSON.stringify({ workspace: { projectOrder: ordered.map(item => item.id) } }),
            '--event-id',
            event,
          ],
        })
        finishAfterPaint({ finish })
        await saving

        return
      }

      const onBoard = Object.values(workspace.state.cards).filter(card => liveTask({ card }))
      const card = workspace.state.cards[preview.id], target = workspace.state.cards[preview.over]
      const project = preview.project && ideasDestination({
        state: workspace.state,
        column: preview.targetScope,
      })

      if (card && project) {
        await command({
          name: 'task',
          args: [
            'project',
            card.id,
            '--project',
            project,
            '--event-id',
            event,
          ],
        })

        return
      }

      if (card && preview.outdent) {
        const roots = projectColumns({
          state: workspace.state,
          cards: onBoard,
          actions: workspace.actions,
          order: [],
        }).find(column => column.id === preview.targetScope)?.cards ?? []
        const anchor = roots.findIndex(item => item.id === preview.over)
        const placed = anchor < 0 ? [
          ...roots,
          card,
        ] : roots.toSpliced(
          anchor + (preview.before ? 0 : 1),
          0,
          card,
        )
        const next = placed[placed.findIndex(item => item.id === card.id) + 1]
        await command({
          name: 'task',
          args: [
            'parent',
            card.id,
            'none',
            '--event-id',
            event,
          ],
        })
        const args = [
          'arrange',
          card.id,
          '--event-id',
          `${event}-place`,
        ]

        if (next) {
          args.push(
            '--before',
            next.id,
          )
        }

        await command({
          name: 'task',
          args,
        })

        return
      }

      if (!card || !target) {
        return
      }

      if (preview.nest) {
        openTaskFamily({
          titanId: preview.titan,
          id: target.id,
        })
        await command({
          name: 'task',
          args: [
            'parent',
            card.id,
            target.id,
            '--event-id',
            event,
          ],
        })

        return
      }

      if (preview.scope !== preview.targetScope) {
        return
      }

      const columns = projectColumns({
        state: workspace.state,
        cards: onBoard,
        actions: workspace.actions,
        order: [],
      })
      const childCards = shownTasks({
        state: workspace.state,
        cards: onBoard.filter(item => item.parentId === card.parentId),
      })
      const siblings = card.parentId ? childCards
        : columns.find(column => column.id === taskProjectGroup({
          state: workspace.state,
          card,
        }))?.cards ?? []
      const ordered = movedOrder({
        items: siblings,
        ...preview,
        key: ({ item }) => item.id,
      })

      if (ordered.every((
        item,
        index,
      ) => item.id === siblings[index]?.id)) {
        return
      }

      const next = ordered[ordered.findIndex(item => item.id === card.id) + 1]
      const args = [
        'arrange',
        card.id,
        '--event-id',
        event,
      ]

      if (next) {
        args.push(
          '--before',
          next.id,
        )
      }

      await command({
        name: 'task',
        args,
      })
    }

    commit().catch((error: Error) => setRootError(error.message))
  }

  const visibleWorkspaceIds = workspaces.map(workspace => workspace.navigation.titanId)
  const workspaceOrder = visibleWorkspaceIds.join(':')

  useLayoutEffect(
    () => {
      const surface = axis.current
      const inner = track.current
      const group = surface?.querySelector<HTMLElement>(`[data-titan-workspace="${CSS.escape(current)}"]`)

      if (!titan.loaded || !surface || !inner || !group) {
        return
      }

      let previous: {
        left: number
        range: number
        available: number
        scroll: number
      } | undefined
      let whole = true
      let phonePage: {
        width: number
        index: number
      } | undefined

      const pageShown = () => Math.round(surface.scrollLeft / surface.clientWidth)

      const pageToFill = () => {
        if (!phonePage) {
          return 0
        }

        return phonePage.width === surface.clientWidth ? pageShown() : phonePage.index
      }

      const fillPhone = () => {
        const width = surface.clientWidth
        const index = pageToFill()
        surface.scrollTo({ left: index * width })
        phonePage = {
          width,
          index,
        }
      }

      const position = () => {
        const left = group.offsetLeft + inner.offsetLeft - surface.offsetLeft

        const range = Math.max(
          0,
          group.offsetWidth - surface.clientWidth,
        )

        return {
          left,
          range,
          available: surface.scrollWidth - surface.clientWidth,
        }
      }

      const rememberScroll = () => {
        if (phonePage?.width === surface.clientWidth) {
          phonePage.index = pageShown()
        }

        if (!previous) {
          return
        }

        const {
          left,
          available,
        } = position()

        if (left === previous.left && available === previous.available) {
          previous.scroll = surface.scrollLeft

          if (!press.current) {
            whole = titanInView({ titan: group })
          }
        }
      }

      const align = () => {
        const {
          left,
          range,
          available,
        } = position()
        group.dataset.axisOffset = String(left)
        group.dataset.axisRange = String(range)

        if (phoneLayout({ width: innerWidth })) {
          fillPhone()
          previous = undefined

          return
        }

        phonePage = undefined
        const actualScroll = surface.scrollLeft
        const lastPosition = previous
        const layoutChanged = lastPosition !== undefined
          && (left !== lastPosition.left || available !== lastPosition.available)
        const scroll = layoutChanged ? lastPosition.scroll : actualScroll
        const kept = previous ? scroll + left - previous.left : actualScroll
        const start = left - Math.max(
          0,
          Math.min(
            available,
            kept,
          ),
        )
        const leavesView = start < 0 || start + group.offsetWidth > surface.clientWidth
        const settles = whole && leavesView
        whole ||= !leavesView

        if (settles && press.current) {
          addEventListener(
            'pointerup',
            align,
            { once: true },
          )
        }

        const destination = settles && !press.current ? left : kept

        if (destination !== actualScroll) {
          surface.scrollTo({ left: destination })
        }

        previous = {
          left,
          range,
          available,
          scroll: surface.scrollLeft,
        }
      }

      surface.addEventListener(
        'scroll',
        rememberScroll,
        { passive: true },
      )
      align()
      anchor.current = align
      const observer = new ResizeObserver(align)
      observer.observe(inner)
      observer.observe(surface)
      surface.querySelectorAll('[data-titan-workspace]').forEach(workspace => observer.observe(workspace))

      return () => {
        surface.removeEventListener(
          'scroll',
          rememberScroll,
        )
        removeEventListener(
          'pointerup',
          align,
        )
        anchor.current = undefined
        observer.disconnect()
      }
    },
    [
      current,
      titan.loaded,
      workspaceOrder,
    ],
  )

  useEffect(
    () => {
      const surface = axis.current

      if (!surface) {
        return
      }

      ownerAxisScroll.current = false

      const follow = () => {
        if (phoneLayout({ width: innerWidth }) || !ownerAxisScroll.current || !titan.loaded || surface.dataset.dragging || titan.navigation.page !== 'titan') {
          return
        }

        const inView = [...surface.querySelectorAll<HTMLElement>('[data-titan-workspace]:not([data-collapsed=true])')]
          .filter(element => titanInView({ titan: element }))
          .map(element => element.dataset.titanWorkspace!)
        const [destination] = inView

        if (destination) {
          ownerAxisScroll.current = false
        }

        if (destination && !inView.includes(current)) {
          titan.navigate({ url: `/titan/${encodeURIComponent(destination)}/` })
            .catch((error: Error) => setRootError(error.message))
        }
      }

      // Opening a Titan can scroll it, so a press opens it only once released.
      const use = (event: Event) => {
        const used = (event.target as Element).closest<HTMLElement>('[data-titan-workspace]')?.dataset.titanWorkspace

        if (press.current || !used || used === current || titan.navigation.page !== 'titan') {
          return
        }

        const url = `/titan/${encodeURIComponent(used)}/`

        if (location.pathname !== url) {
          titan.navigate({
            url,
            replace: true,
          }).catch((error: Error) => setRootError(error.message))
        }
      }

      const wheel = (event: WheelEvent) => {
        if (Math.abs(event.deltaX) > Math.abs(event.deltaY) || event.shiftKey) {
          ownerAxisScroll.current = true
        }
      }

      const down = (event: PointerEvent) => {
        press.current = {
          x: event.clientX,
          y: event.clientY,
        }

        if (event.target === surface) {
          ownerAxisScroll.current = true
        }
      }

      const move = (event: PointerEvent) => {
        const from = press.current
        const sideways = from !== null
          && Math.abs(event.clientX - from.x) > Math.abs(event.clientY - from.y)

        if (sideways && !surface.dataset.dragging) {
          ownerAxisScroll.current = true
        }
      }

      const up = () => {
        press.current = null
      }

      const forgetOwnerScrollOnResize = () => {
        ownerAxisScroll.current = false
      }

      const controller = new AbortController()
      const options = {
        passive: true,
        signal: controller.signal,
      }
      surface.addEventListener(
        'click',
        use,
        {
          ...options,
          capture: true,
        },
      )
      surface.addEventListener(
        'focusin',
        use,
        options,
      )
      surface.addEventListener(
        'wheel',
        wheel,
        options,
      )
      surface.addEventListener(
        'pointerdown',
        down,
        options,
      )
      surface.addEventListener(
        'pointermove',
        move,
        options,
      )
      addEventListener(
        'pointerup',
        up,
        options,
      )
      addEventListener(
        'pointercancel',
        up,
        options,
      )
      addEventListener(
        'resize',
        forgetOwnerScrollOnResize,
        options,
      )

      surface.addEventListener(
        'scrollend',
        follow,
      )

      return () => {
        controller.abort()
        surface.removeEventListener(
          'scrollend',
          follow,
        )
      }
    },
    [
      current,
      titan.navigate,
      titan.navigation.page,
      titan.loaded,
    ],
  )

  const navigate = useCallback(
    async ({
      url,
      replace,
    }: {
      url: string
      replace?: boolean
    }) => {
      const destination = decodeURIComponent(new URL(
        url,
        location.href,
      ).pathname.split('/')[2]!)

      if (!phoneLayout({ width: innerWidth })) {
        titan.commandFor({ id: destination })({
          name: 'view',
          args: [
            'set',
            '--json',
            JSON.stringify({
              workspace: {
                collapsed: false,
                chatCollapsed: false,
              },
            }),
            '--event-id',
            crypto.randomUUID(),
          ],
        }).catch((error: Error) => setRootError(error.message))
      }

      await navigatePage({
        url,
        replace,
      })
      const group = document.querySelector<HTMLElement>(`[data-titan-workspace="${CSS.escape(destination)}"]`)

      if (group) {
        showTitan({ titan: group })
      }

      if (!phoneLayout({ width: innerWidth })) {
        group?.querySelector<HTMLElement>('.titan-chat .composer .composer-text')?.focus({ preventScroll: true })
      }

      alignment.current?.abort()
      const controller = new AbortController()
      alignment.current = controller

      if (group && await afterSteadyLayout({
        element: group,
        signal: controller.signal,
      })) {
        showTitan({ titan: group })
      }
    },
    [
      titan.commandFor,
      navigatePage,
    ],
  )

  const openCard = ({
    titanId,
    id,
  }: {
    titanId: string
    id?: string
  }) => {
    openWorkspaceTarget({
      navigate,
      target: {
        titan: titanId,
        id,
      },
    }).catch((error: Error) => rootNotify({ text: error.message }))
  }

  const actOnComputer = ({
    titanId,
    task,
    action,
  }: {
    titanId: string
    task: string
    action: TaskAction
  }) => {
    titan.commandFor({ id: titanId })({
      name: 'computer',
      args: [
        '--task',
        task,
        '--do',
        action,
      ],
    }).catch((error: Error) => rootNotify({ text: error.message }))
  }

  const anyTask = useStableActions({
    actions: {
      openCard,
      actOnComputer,
    },
  })

  return (
    <AnyTaskContext value={anyTask}>
      <HypnosViewContext value={hypnos}>
        <MotionConfig
          reducedMotion={duration === 0 ? 'always' : 'user'}
          skipAnimations={duration === 0}
          transition={{
            duration: duration / 1000,
            ease: MOTION_EASING,
          }}
        >
          <ProfileSurface name="sortable">
            <SortableWorkspace
              root={axis}
              move={({ preview }) => startTransition(() => setPreview(preview))}
              drop={drop}
            >
              <WorkspaceViewport axis={axis}>
                <motion.div
                  onBeforeLayoutMeasure={() => anchor.current?.()}
                  ref={axis}
                  className="workspace-axis flex h-dvh snap-x snap-proximity items-stretch overflow-x-auto overflow-y-hidden overscroll-x-contain pt-topbar-height pb-safe-bottom has-[[data-resizing=true]]:snap-none data-[dragging]:cursor-grabbing data-[page=settings]:overflow-hidden max-phone:snap-none! max-phone:overflow-x-hidden [&[data-dragging]_*]:cursor-grabbing! [&[data-dragging]_*]:select-none!"
                  data-hypnos-view={hypnos.shown || undefined}
                  data-page={titan.navigation.page}
                  aria-label="Titans"
                >
                  <div ref={track} data-sort-surface="titan-axis" className={`workspace-track relative flex h-full w-max shrink-0 items-stretch keep-last-size ${covered ? 'content-kept' : ''}`}>
                    <SortGroup id="titan-axis" items={visibleWorkspaceIds}>
                      {workspaces.map(workspace => (
                        <ProfileSurface
                          key={workspace.viewKey}
                          name="workspace"
                          titanId={workspace.navigation.titanId}
                        >
                          <WorkspaceInstance
                            active={workspace.navigation.titanId === current}
                            covered={covered}
                            navigatePage={navigatePage}
                            navigate={navigate}
                            edits={shownEdits}
                            settings={settings}
                            preview={preview?.titan === workspace.navigation.titanId
                              ? preview : null}
                            titan={workspaceConnection}
                            workspace={workspace}
                          />
                        </ProfileSurface>
                      ))}
                    </SortGroup>
                  </div>
                </motion.div>
              </WorkspaceViewport>
            </SortableWorkspace>
          </ProfileSurface>
          {settingsPage.shown && (
            <AppSettings
              titan={titan}
              page={settingsPage}
              notify={rootNotify}
              openCard={openCard}
            />
          )}
          {hypnos.error && (
            <StatusNotice role="alert">{hypnos.error}<IconButton
              label="Dismiss"
              onClick={() => hypnos.dismissError()}
              icon="close"
            />
            </StatusNotice>
          )}
          {rootError && (
            <StatusNotice role="alert">{rootError}<IconButton
              label="Dismiss"
              onClick={() => setRootError('')}
              icon="close"
            />
            </StatusNotice>
          )}
          <NewerVersionNotice />
          <UsageWindow
            command={titan.command}
            connected={titan.connected}
            commandFor={titan.commandFor}
            openCard={openCard}
          />
          <DocumentWindow
            commandFor={titan.commandFor}
            connected={titan.connected}
            notify={rootNotify}
          />
        </MotionConfig>
      </HypnosViewContext>
    </AnyTaskContext>
  )
}
