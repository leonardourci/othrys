import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEventHandler, type ReactNode } from 'react'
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
  titan.asks ?? titan.projects.reduce(
    (
      count,
      project,
    ) => count + project.asks,
    0,
  )

function TitanChip({
  titan,
  current,
  expanded,
  onClick,
  children,
}: {
  titan: TitanSummary
  current: boolean
  expanded?: boolean
  onClick: MouseEventHandler<HTMLButtonElement>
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
      aria-haspopup={current ? 'menu' : undefined}
      aria-expanded={expanded}
      onClick={onClick}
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
  const at = items.indexOf(document.activeElement as HTMLElement)
  const targets: Record<string, number> = {
    ArrowDown: (at + 1) % items.length,
    ArrowUp: (at <= 0 ? items.length : at) - 1,
    Home: 0,
    End: items.length - 1,
  }
  const target = targets[key]

  if (target === undefined) {
    return false
  }

  items[target]?.focus()

  return true
}

// Hovering opens the panel until the pointer leaves; a click keeps it until a choice, Escape or a press elsewhere.
function TitanDropdown({
  label,
  chip,
  children,
}: {
  label: string
  chip({
    expanded,
    toggle,
  }: {
    expanded: boolean
    toggle(): void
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

  const later = ({
    delay,
    next,
  }: {
    delay: number
    next({ current }: { current: typeof open }): typeof open
  }) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(
      () => setOpen(current => next({ current })),
      delay,
    )
  }

  const leave = () => later({
    delay: HOVER_CLOSE_MS,
    next: ({ current }) => current === 'hover' && !dragging.current ? null : current,
  })

  useEffect(
    () => () => clearTimeout(timer.current),
    [],
  )

  // A drag that ends outside the panel sends no further pointerleave.
  useEffect(
    () => {
      if (!dragged && anchor.current && !anchor.current.matches(':hover')) {
        leave()
      }
    },
    [dragged],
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
        // A keyboard drag takes Escape for itself and marks it handled.
        if (event.key === 'Escape' && !event.defaultPrevented) {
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
      const box = anchor.current?.querySelector('.titan-chip')?.getBoundingClientRect()

      if (!shown || !element || !box) {
        return
      }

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
      onPointerEnter={event => {
        if (event.pointerType === 'mouse') {
          later({
            delay: HOVER_OPEN_MS,
            next: ({ current }) => current ?? 'hover',
          })
        }
      }}
      onPointerLeave={leave}
      onBlur={({ relatedTarget }) => {
        if (relatedTarget && !anchor.current?.contains(relatedTarget)) {
          close()
        }
      }}
    >
      {chip({
        expanded: shown,
        toggle,
      })}
      {shown && (
        // Not a popover: the top layer would cover the row being dragged.
        <FloatingPanel
          ref={panel}
          role="menu"
          aria-label={label}
          className="titan-menu menu-items z-80 flex max-h-menu-height w-65 max-w-menu-viewport flex-col rounded-lg p-1"
          // eslint-disable-next-line othrys/object-params -- React owns the div event signature.
          onKeyDown={event => {
            if (!dragged && focusStep({
              panel: event.currentTarget,
              key: event.key,
            })) {
              event.preventDefault()
            }
          }}
          // eslint-disable-next-line othrys/object-params -- React owns the div event signature.
          onClick={event => {
            if ((event.target as Element).closest('button')) {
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
  return <p className="px-2.5 pt-1 pb-1.5 text-meta font-semibold tracking-eyebrow text-muted uppercase">{titanTitle(titan)}</p>
}

function OtherTitan({
  titan,
  navigate,
  openProject,
  addProject,
}: {
  titan: TitanSummary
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
      chip={() => (
        <TitanChip
          titan={titan}
          current={false}
          onClick={() => navigate({ url: `/titan/${encodeURIComponent(titan.id)}/` })}
        />
      )}
    >
      <MenuTitle titan={titan} />
      {titan.projects.map(project => (
        <Button
          key={project.name}
          role="menuitem"
          variant="menu-choice"
          className="w-full flex-none"
          onClick={() => openProject({
            titan: titan.id,
            path: project.name,
          })}
        >
          <span>{project.name}</span>
          <div><WaitingCount count={project.asks} /></div>
        </Button>
      ))}
      <Button
        role="menuitem"
        variant="menu-choice"
        className="w-full flex-none text-gold"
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
  navigate,
  createTitan,
  menu,
  openProject,
  addProject,
}: {
  titans: TitanSummary[]
  current: string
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
              }) => (
                <TitanChip
                  titan={titan}
                  current
                  expanded={expanded}
                  onClick={toggle}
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
