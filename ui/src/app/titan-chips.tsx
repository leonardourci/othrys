import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEventHandler, type MouseEventHandler, type ReactNode } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import type { TitanSummary } from '#core/server-titans.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { DisclosureChevron } from '#web-shared/ui/disclosure-chevron.tsx'
import { FloatingPanel } from '#web-shared/ui/floating-panel.tsx'
import { applyRuntimeStyle } from '#web-shared/ui/runtime-style.ts'
import { SortGroup, useSortState } from '#web-shared/ui/sortable.tsx'
import { SortableChip } from '#web-shared/ui/sortable-chip.tsx'
import { WaitingCount } from '#web-shared/ui/waiting-count.tsx'
import { TitanLabel } from '#web-titan/titan-title.tsx'
import { titanTitle } from './view.ts'

const HOVER_OPEN_MS = 120
const HOVER_CLOSE_MS = 200
const PANEL_GAP = 6
const VIEWPORT_GAP = 8

export const titanWaiting = ({ titan }: { titan: TitanSummary }) =>
  titan.needsYou ?? titan.projects.reduce(
    (
      count,
      project,
    ) => count + project.needsYou,
    0,
  )

function TitanChip({
  titan,
  current,
  expanded,
  onClick,
  onKeyDownCapture,
  children,
}: {
  titan: TitanSummary
  current: boolean
  expanded?: boolean
  onClick: MouseEventHandler<HTMLButtonElement>
  onKeyDownCapture?: KeyboardEventHandler<HTMLButtonElement>
  children?: ReactNode
}) {
  return (
    <SortableChip
      item={{
        id: titan.id,
        kind: 'titan',
        scope: 'titans',
        titan: titan.id,
      }}
      variant="titan"
      aria-current={current ? 'page' : undefined}
      aria-haspopup="menu"
      aria-expanded={expanded}
      onClick={onClick}
      onKeyDownCapture={onKeyDownCapture}
    >
      <TitanLabel name={titan.name} icon={titan.icon} size={ICON_SIZE.control} />
      <WaitingCount count={titanWaiting({ titan })} />
      {children}
    </SortableChip>
  )
}

const menuItems = ({ panel }: { panel: HTMLElement }) =>
  [...panel.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')]

function focusStep({
  panel,
  key,
}: {
  panel: HTMLElement
  key: string
}) {
  const items = menuItems({ panel })

  if (items.length === 0) {
    return false
  }

  const at = items.indexOf(document.activeElement as HTMLElement)
  const targets: Record<string, number> = {
    ArrowDown: (at + 1) % items.length,
    ArrowUp: (at <= 0 ? items.length : at) - 1,
    Home: 0,
    End: items.length - 1,
  }

  if (!Object.hasOwn(
    targets,
    key,
  )) {
    return false
  }

  items[targets[key]]?.focus()

  return true
}

function TitanDropdown({
  label,
  chip,
  children,
}: {
  label: string
  chip({
    expanded,
    toggle,
    openFromKeyboard,
  }: {
    expanded: boolean
    toggle(): void
    openFromKeyboard: KeyboardEventHandler<HTMLButtonElement>
  }): ReactNode
  children: ReactNode
}) {
  const anchor = useRef<HTMLSpanElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const dragged = useSortState().active?.kind
  const dragging = useRef(dragged)
  dragging.current = dragged
  const [
    open,
    setOpen,
  ] = useState<'hover' | 'click' | null>(null)
  const shown = !!open && dragged !== 'titan'

  const close = () => {
    clearTimeout(timer.current)

    if (panel.current?.contains(document.activeElement)) {
      anchor.current?.querySelector<HTMLElement>('.titan-chip')?.focus()
    }

    setOpen(null)
  }

  const openOnPointerEnter = () => {
    clearTimeout(timer.current)

    if (open || dragging.current) {
      return
    }

    timer.current = setTimeout(
      () => {
        if (!dragging.current) {
          setOpen('hover')
        }
      },
      HOVER_OPEN_MS,
    )
  }

  const closeOnPointerLeave = () => {
    clearTimeout(timer.current)

    if (open !== 'hover') {
      return
    }

    timer.current = setTimeout(
      () => {
        if (!dragging.current) {
          close()
        }
      },
      HOVER_CLOSE_MS,
    )
  }

  useEffect(
    () => () => clearTimeout(timer.current),
    [],
  )

  useEffect(
    () => {
      const pointerOverChip = anchor.current?.querySelector('.titan-chip:hover')
      const pointerOverPanel = panel.current?.matches(':hover')

      if (!dragged && open === 'hover' && !pointerOverChip && !pointerOverPanel) {
        closeOnPointerLeave()
      }
    },
    [
      dragged,
      open,
    ],
  )

  useEffect(
    () => {
      if (!shown) {
        return
      }

      const outside = (event: PointerEvent) => {
        if (!anchor.current?.contains(event.target as Node)) {
          close()
        }
      }

      const escape = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !dragging.current) {
          event.preventDefault()
          close()
        }
      }

      document.addEventListener(
        'pointerdown',
        outside,
      )
      document.addEventListener(
        'keydown',
        escape,
      )

      return () => {
        document.removeEventListener(
          'pointerdown',
          outside,
        )
        document.removeEventListener(
          'keydown',
          escape,
        )
      }
    },
    [shown],
  )

  useLayoutEffect(
    () => {
      const element = panel.current
      const chipElement = anchor.current?.querySelector('.titan-chip')

      if (!shown || !element || !chipElement) {
        return
      }

      const position = () => {
        const box = chipElement.getBoundingClientRect()
        applyRuntimeStyle({
          element,
          values: {
            left: Math.max(
              VIEWPORT_GAP,
              Math.min(
                box.left,
                innerWidth - element.offsetWidth - VIEWPORT_GAP,
              ),
            ),
            top: box.bottom + PANEL_GAP,
          },
        })
      }

      position()
      const nav = chipElement.closest('nav')
      nav?.addEventListener(
        'scroll',
        position,
      )
      window.addEventListener(
        'resize',
        position,
      )

      return () => {
        nav?.removeEventListener(
          'scroll',
          position,
        )
        window.removeEventListener(
          'resize',
          position,
        )
      }
    },
    [shown],
  )

  useLayoutEffect(
    () => {
      if (open === 'click' && panel.current) {
        menuItems({ panel: panel.current })[0]?.focus()
      }
    },
    [open],
  )

  const toggle = () => {
    clearTimeout(timer.current)

    if (open === 'click') {
      close()
    } else {
      setOpen('click')
    }
  }

  return (
    <span
      ref={anchor}
      className="titan-hover contents"
      // eslint-disable-next-line no-restricted-syntax -- Mouse-only hover card; ArrowDown opens the menu from the keyboard, focus alone does not, and a tap navigates.
      onPointerEnter={event => {
        if (event.pointerType === 'mouse') {
          openOnPointerEnter()
        }
      }}
      onPointerLeave={closeOnPointerLeave}
      onBlur={({ relatedTarget }) => {
        if (relatedTarget && !anchor.current?.contains(relatedTarget)) {
          clearTimeout(timer.current)
          setOpen(null)
        }
      }}
    >
      {chip({
        expanded: shown,
        toggle,
        openFromKeyboard: ({
          key,
          nativeEvent,
        }) => {
          if (key !== 'ArrowDown' || dragging.current) {
            return
          }

          nativeEvent.preventDefault()
          clearTimeout(timer.current)

          if (open === 'click' && panel.current) {
            menuItems({ panel: panel.current })[0]?.focus()
          }

          setOpen('click')
        },
      })}
      {shown && (
        <FloatingPanel
          ref={panel}
          role="menu"
          aria-label={label}
          className="titan-menu menu-items z-80 flex max-h-menu-height w-65 max-w-menu-viewport flex-col rounded-lg p-1"
          // eslint-disable-next-line no-restricted-syntax -- Keeps the mouse-opened menu from closing while the pointer is over it.
          onPointerEnter={() => clearTimeout(timer.current)}
          onKeyDown={({
            currentTarget,
            key,
            nativeEvent,
          }) => {
            if (!dragged && focusStep({
              panel: currentTarget,
              key,
            })) {
              nativeEvent.preventDefault()
            }
          }}
          onClick={({ target }) => {
            if (target instanceof Element && target.closest('[role="menuitem"]')) {
              close()
            }
          }}
        >
          {children}
        </FloatingPanel>
      )}
    </span>
  )
}

export function MenuTitle({ titan }: { titan: TitanSummary }) {
  return <p className="px-2.5 pt-1 pb-1.5 text-meta font-bold tracking-eyebrow text-muted uppercase">{titanTitle(titan)}</p>
}

function OtherTitan({
  titan,
  connected,
  navigate,
  openProject,
  addProject,
}: {
  titan: TitanSummary
  connected: boolean
  navigate({ url }: { url: string }): Promise<void>
  openProject({
    titan,
    path,
  }: {
    titan: string
    path: string
  }): void
  addProject({ titan }: { titan: string }): void
}) {
  return (
    <TitanDropdown
      label={`${titanTitle(titan)} projects`}
      chip={({
        expanded,
        openFromKeyboard,
      }) => (
        <TitanChip
          titan={titan}
          current={false}
          expanded={expanded}
          onKeyDownCapture={openFromKeyboard}
          onClick={() => navigate({ url: `/titan/${encodeURIComponent(titan.id)}/` })}
        />
      )}
    >
      <MenuTitle titan={titan} />
      <div className="project-list flex max-h-76.5 min-h-0 flex-col overflow-y-auto" role="group" aria-label="Projects">
        {titan.projects.map(project => (
          <Button
            key={project.name}
            role="menuitem"
            tabIndex={-1}
            variant="menu-choice"
            className="w-full flex-none"
            onClick={() => openProject({
              titan: titan.id,
              path: project.name,
            })}
          >
            <span>{project.name}</span>
            <span className="flex-none!"><WaitingCount count={project.needsYou} /></span>
          </Button>
        ))}
      </div>
      <Button
        role="menuitem"
        tabIndex={-1}
        variant="menu-choice"
        className="w-full flex-none text-gold"
        disabled={!connected}
        onClick={() => addProject({ titan: titan.id })}
      >
        <Icon name="plus" size={ICON_SIZE.inline} />
        <span>Add project</span>
      </Button>
    </TitanDropdown>
  )
}

export function TitanChips({
  titans,
  current,
  connected,
  navigate,
  createTitan,
  menu,
  openProject,
  addProject,
}: {
  titans: TitanSummary[]
  current: string
  connected: boolean
  navigate({ url }: { url: string }): Promise<void>
  createTitan(): unknown
  menu: ReactNode
  openProject({
    titan,
    path,
  }: {
    titan: string
    path: string
  }): void
  addProject({ titan }: { titan: string }): void
}) {
  return (
    <nav data-sort-surface={`titan-chips:${current}`} className="titan-chips flex min-w-0 items-center gap-1.5 overflow-x-auto overflow-y-hidden" aria-label="Titan navigation">
      <SortGroup id={`titan-chips:${current}`} items={titans.map(titan => titan.id)}>
        {titans.map((
          titan,
          index,
        ) => {
          const polis = titan.polis ?? 'shared'
          const previousPolis = titans[index - 1]?.polis ?? 'shared'
          const startsPolis = index > 0 && previousPolis !== polis
          const chip = titan.id === current ? (
            <TitanDropdown
              label={`${titanTitle(titan)} menu`}
              chip={({
                expanded,
                toggle,
                openFromKeyboard,
              }) => (
                <TitanChip
                  titan={titan}
                  current
                  expanded={expanded}
                  onClick={toggle}
                  onKeyDownCapture={openFromKeyboard}
                >
                  <DisclosureChevron expanded={expanded} />
                </TitanChip>
              )}
            >
              {menu}
            </TitanDropdown>
          ) : (
            <OtherTitan
              titan={titan}
              connected={connected}
              navigate={navigate}
              openProject={openProject}
              addProject={addProject}
            />
          )

          return (
            <Fragment key={titan.id}>
              {startsPolis && <span aria-hidden className="polis-gap w-2.5 flex-none" />}
              {chip}
            </Fragment>
          )
        })}
      </SortGroup>
      <IconButton
        label="New Titan"
        onClick={createTitan}
        icon="plus"
      />
    </nav>
  )
}
