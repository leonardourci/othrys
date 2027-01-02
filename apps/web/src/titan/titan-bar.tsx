import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { useLayoutEffect, useRef, useState, type ReactNode, type TouchEvent } from 'react'
import type { TitanSummary } from '#connection/server-titans.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Chip, ChipButton } from '#web-shared/ui/chip.tsx'
import { Button, HOLD_MS } from '#web-shared/ui/controls.tsx'
import { menuPoint, opensMenu } from '#web-shared/ui/menu.tsx'
import { SortGroup } from '#web-shared/ui/sortable.tsx'
import { useSortableProps } from '#web-shared/ui/sortable-chip.tsx'
import { WaitingCount } from '#web-shared/ui/waiting-count.tsx'
import { TitanNameEditor, type TitanIdentity } from './titan-title.tsx'
import { TitanMenu, type TitanMenuPlace } from './titan-menu.tsx'
import { titanTitle } from '#web-app/view.ts'

const OTHERS_NAMELESS = 1
const FEWEST_HIDDEN = 2
const SEGMENT_BUTTON = 'min-h-0 min-w-0 touch-none gap-1 rounded-full border-0 p-0 text-meta font-bold any-pointer-coarse:touch-auto'
const EXPANDED_TOUCH_TARGET = '-my-2.25 h-11 min-w-11 enabled:hover:bg-transparent'
const EDITED_SEGMENT = '[&_.input]:h-6 [&_.input]:w-auto! [&_.input]:min-w-24 [&_.input]:py-0! [&_.input]:whitespace-nowrap [&_.titan-name-note]:hidden'
const CORNER = 'absolute -top-2 -right-2.5'
const DRAGGED_SEGMENT = '[[data-drag-preview]_&]:rounded-full [[data-drag-preview]_&]:border [[data-drag-preview]_&]:border-line [[data-drag-preview]_&]:bg-surface [[data-drag-preview]_&]:px-2'

export interface NavigationSheet {
  id: string
  open({ opener }: { opener: HTMLElement }): void
  expanded: boolean
  onlyWhenTitansHidden: boolean
}

interface Editing {
  titan: string
  pickIcon: boolean
}

interface SegmentActions {
  open({ titan }: { titan: string }): void
  stop: ReactNode
  stopped: boolean
  navigation: NavigationSheet
  openMenu({ place }: { place: TitanMenuPlace }): void
  editing?: Editing
  rename({
    titan,
    name,
    icon,
  }: TitanIdentity & { titan: string }): void
  stopEditing(): void
  taken({ titan }: { titan: string }): string[]
}

export const titanWaiting = ({ titan }: { titan: TitanSummary }) =>
  titan.needsYou ?? titan.projects.reduce(
    (
      count,
      project,
    ) => count + project.needsYou,
    0,
  )

const hiddenTitans = ({
  level,
  others,
}: {
  level: number
  others: number
}) => {
  const steps = level - OTHERS_NAMELESS

  return steps > 0 ? Math.min(
    others,
    steps + FEWEST_HIDDEN - 1,
  ) : 0
}

const mostFolded = ({ others }: { others: number }) => {
  const hidingSteps = Math.max(
    0,
    others - FEWEST_HIDDEN + 1,
  )
  const dropsOpenName = 1

  return OTHERS_NAMELESS + hidingSteps + dropsOpenName
}

const waitingIn = ({ titans }: { titans: TitanSummary[] }) => titans.reduce(
  (
    count,
    titan,
  ) => count + titanWaiting({ titan }),
  0,
)

function useFitLevel({
  content,
  most,
}: {
  content: string
  most: number
}) {
  const ref = useRef<HTMLElement>(null)
  const [
    width,
    setWidth,
  ] = useState(0)
  const key = `${width}|${content}`
  const unmeasured = {
    key,
    level: 0,
    fewest: 0,
    enough: most,
  }
  const [
    fit,
    setFit,
  ] = useState(unmeasured)
  const {
    level,
    fewest,
    enough,
  } = fit.key === key ? fit : unmeasured

  useLayoutEffect(
    () => {
      const element = ref.current

      if (!element) {
        return
      }

      const observer = new ResizeObserver(() => setWidth(Math.round(element.clientWidth)))
      observer.observe(element)

      return () => observer.disconnect()
    },
    [],
  )

  useLayoutEffect(
    () => {
      const element = ref.current

      if (!element || fewest >= enough) {
        return
      }

      const overflows = element.scrollWidth > element.clientWidth
      const low = overflows ? level + 1 : fewest
      const high = overflows ? enough : level

      // KEEP: halves the range, because React stops after 50 updates in a row and one level per render passes that.
      setFit({
        key,
        level: Math.floor((low + high) / 2),
        fewest: low,
        enough: high,
      })
    },
    [
      key,
      level,
      fewest,
      enough,
    ],
  )

  return {
    ref,
    level,
  }
}

function useLongPress({ open }: {
  open({
    at,
    opener,
  }: Pick<TitanMenuPlace, 'at' | 'opener'>): void
}) {
  const hold = useRef<{
    timer?: ReturnType<typeof setTimeout>
    done: boolean
  }>({ done: false })

  const release = () => clearTimeout(hold.current.timer)

  return {
    start: ({
      touches,
      currentTarget,
    }: TouchEvent<HTMLElement>) => {
      const touch = touches[0]
      hold.current.done = false
      release()

      if (!touch) {
        return
      }

      hold.current.timer = setTimeout(
        () => {
          hold.current.done = true
          open({
            at: {
              x: touch.clientX,
              y: touch.clientY,
            },
            opener: currentTarget,
          })
        },
        HOLD_MS,
      )
    },
    release,
    consumeLongPressClick: () => {
      const done = hold.current.done
      hold.current.done = false

      return done
    },
  }
}

function TitanSegment({
  titan,
  current,
  named,
  actions,
  sheet,
}: {
  titan: TitanSummary
  current: boolean
  named: boolean
  actions: SegmentActions
  sheet?: NavigationSheet
}) {
  const editing = actions.editing?.titan === titan.id ? actions.editing : undefined
  const navigation = current ? sheet : undefined
  const stopped = current && actions.stopped
  const name = stopped ? `${titanTitle(titan)}, stopped` : titanTitle(titan)
  const label = navigation ? `${name}: open navigation` : name
  const overPadding = named ? '' : '-mx-2'
  const height = navigation ? `${EXPANDED_TOUCH_TARGET} ${overPadding}` : 'h-full'
  const openMenu = ({
    at,
    opener,
  }: Pick<TitanMenuPlace, 'at' | 'opener'>) => actions.openMenu({
    place: {
      titan: titan.id,
      at,
      opener,
    },
  })
  const press = useLongPress({ open: openMenu })
  const sortable = useSortableProps({
    item: {
      id: titan.id,
      kind: 'titan',
      scope: 'titans',
      titan: titan.id,
    },
    disabledSort: !!editing,
    className: `${height} ${SEGMENT_BUTTON} ${DRAGGED_SEGMENT}`,
  })
  const look = current ? 'selected' : 'plain'
  const segment = 'titan-segment flex-none'

  if (editing) {
    return (
      <Chip look={look} className={`${segment} ${EDITED_SEGMENT}`}>
        <TitanNameEditor
          saved={{
            name: titan.name,
            icon: titan.icon ?? TITAN_MARK,
          }}
          taken={actions.taken({ titan: titan.id })}
          iconSize={ICON_SIZE.control}
          pickIcon={editing.pickIcon}
          save={({
            name,
            icon,
          }) => {
            actions.stopEditing()
            actions.rename({
              titan: titan.id,
              name,
              icon,
            })
          }}
          cancel={actions.stopEditing}
        />
      </Chip>
    )
  }

  return (
    <Chip look={look} className={segment}>
      <Button
        {...sortable}
        aria-current={current ? 'page' : undefined}
        aria-label={label}
        aria-haspopup={navigation ? 'dialog' : undefined}
        aria-expanded={navigation ? navigation.expanded : undefined}
        aria-controls={navigation?.id}
        aria-describedby={navigation ? undefined : sortable['aria-describedby']}
        onContextMenu={event => {
          event.preventDefault()
          openMenu({
            at: menuPoint({ event }),
            opener: event.currentTarget,
          })
        }}
        onTouchStart={press.start}
        onTouchMove={press.release}
        onTouchEnd={press.release}
        onTouchCancel={press.release}
        onKeyDown={event => {
          if (opensMenu({ event })) {
            event.preventDefault()
            openMenu({
              at: menuPoint({ event: { currentTarget: event.currentTarget } }),
              opener: event.currentTarget,
            })

            return
          }

          if (navigation && event.key === ' ') {
            return
          }

          sortable.onKeyDown?.(event)
        }}
        onClick={({ currentTarget }) => {
          if (press.consumeLongPressClick()) {
            return
          }

          if (!navigation) {
            actions.open({ titan: titan.id })

            return
          }

          currentTarget.focus({ preventScroll: true })
          navigation.open({ opener: currentTarget })
        }}
      >
        <span className={`inline-flex ${current ? 'text-slate' : 'text-muted'}`}><Icon name={titan.icon ?? TITAN_MARK} size={ICON_SIZE.control} /></span>
        {named && <span className={`titan-label whitespace-nowrap ${current ? 'text-ink' : 'text-muted'}`}>{titanTitle(titan)}</span>}
        {stopped && <span className="titan-stopped inline-flex text-gold"><Icon name="pause" size={ICON_SIZE.control} /></span>}
        <WaitingCount count={titanWaiting({ titan })} tone="slate" />
      </Button>
      {current && actions.stop && <span className="-mr-1.5 flex items-center [&_.button]:size-4.5 [&_.button]:min-h-0 [&_.button]:rounded-full [&_.button]:p-0">{actions.stop}</span>}
    </Chip>
  )
}

function MoreTitans({
  titans,
  navigation,
}: {
  titans: TitanSummary[]
  navigation: NavigationSheet
}) {
  const waiting = waitingIn({ titans })
  const waitingWords = waiting > 0 ? `, ${waiting} waiting for you` : ''

  return (
    <ChipButton
      className="flex-none font-bold text-muted"
      aria-label={`${titans.length} more Titans${waitingWords}`}
      aria-haspopup="dialog"
      aria-expanded={navigation.expanded}
      aria-controls={navigation.id}
      onClick={({ currentTarget }) => {
        currentTarget.focus({ preventScroll: true })
        navigation.open({ opener: currentTarget })
      }}
    >+{titans.length}
      <span className={CORNER}><WaitingCount count={waiting} /></span>
    </ChipButton>
  )
}

export function TitanBar({
  titans,
  selected,
  open,
  stop,
  stopped,
  create,
  navigation,
  surface,
  menu,
  rename,
}: {
  titans: TitanSummary[]
  selected?: string
  open({ titan }: { titan: string }): void
  stop: ReactNode
  stopped: boolean
  create: ReactNode
  navigation: NavigationSheet
  surface: string
  menu({ titan }: { titan: TitanSummary }): ReactNode
  rename: SegmentActions['rename']
}) {
  const [
    place,
    setPlace,
  ] = useState<TitanMenuPlace | null>(null)
  const [
    editing,
    setEditing,
  ] = useState<Editing>()
  const menuTitan = place && titans.find(titan => titan.id === place.titan)

  const closeMenu = () => {
    place?.opener.focus({ preventScroll: true })
    setPlace(null)
  }

  const actions: SegmentActions = {
    open,
    stop,
    stopped,
    navigation,
    openMenu: ({ place: next }) => setPlace(current => disclosureValue({
      current,
      opened: next,
      closed: null,
      same: ({
        current,
        opened,
      }) => current?.titan === opened?.titan,
    })),
    editing,
    rename,
    stopEditing: () => setEditing(undefined),
    taken: ({ titan: id }) => titans.filter(titan => titan.id !== id).map(titan => titan.name),
  }
  const others = titans.filter(titan => titan.id !== selected)
  const most = mostFolded({ others: others.length })
  const content = JSON.stringify([
    selected,
    titans.map(titan => [
      titan.id,
      titan.name,
      titan.icon,
      titanWaiting({ titan }),
    ]),
    editing,
    stopped,
  ])
  const {
    ref,
    level,
  } = useFitLevel({
    content,
    most,
  })
  const hiddenCount = others.length >= FEWEST_HIDDEN ? hiddenTitans({
    level,
    others: others.length,
  }) : 0
  const hidden = others.slice(others.length - hiddenCount)
  const shown = titans.filter(titan => !hidden.includes(titan))
  const sheet = hidden.length > 0 || !navigation.onlyWhenTitansHidden ? navigation : undefined

  return (
    <nav
      ref={ref}
      data-fit={level}
      data-sort-surface={`titan-bar:${surface}`}
      className="titan-bar flex min-w-0 flex-1 items-center gap-1.5 self-stretch overflow-hidden max-phone:gap-0.5"
      aria-label="Titan navigation"
    >
      {shown.length > 0 && (
        <div role="group" aria-label="Titans" className="flex flex-none items-center gap-1.5">
          <SortGroup id={`titan-bar:${surface}`} items={shown.map(titan => titan.id)}>
            {shown.map(titan => (
              <TitanSegment
                key={titan.id}
                titan={titan}
                current={titan.id === selected}
                named={titan.id === selected ? level < most : level < OTHERS_NAMELESS}
                actions={actions}
                sheet={sheet}
              />
            ))}
          </SortGroup>
        </div>
      )}
      {hidden.length > 0 && <MoreTitans titans={hidden} navigation={navigation} />}
      {titans.length > 0 && create}
      {place && menuTitan && (
        <TitanMenu
          titan={menuTitan}
          at={place.at}
          opener={place.opener}
          close={closeMenu}
          rename={() => setEditing({
            titan: menuTitan.id,
            pickIcon: false,
          })}
          changeIcon={() => setEditing({
            titan: menuTitan.id,
            pickIcon: true,
          })}
        >
          {menu({ titan: menuTitan })}
        </TitanMenu>
      )}
    </nav>
  )
}
