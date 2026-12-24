import { useLayoutEffect, useRef, useState, type ReactNode, type TouchEvent } from 'react'
import type { TitanSummary } from '#core/server-titans.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import type { Polis } from '#poleis/poleis.service.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button, HOLD_MS } from '#web-shared/ui/controls.tsx'
import { polisIconId } from '#web-shared/ui/icons/identity.ts'
import { menuPoint, opensMenu } from '#web-shared/ui/menu.tsx'
import { SortGroup } from '#web-shared/ui/sortable.tsx'
import { useSortableProps } from '#web-shared/ui/sortable-chip.tsx'
import { WaitingCount } from '#web-shared/ui/waiting-count.tsx'
import { TitanNameEditor, type TitanIdentity } from '#web-titan/titan-title.tsx'
import { PolisLooks, polisTone } from './polis-looks.tsx'
import { lastTitanIn, useRememberLastTitan } from './polis-last-titan.ts'
import { TitanMenu, type TitanMenuPlace } from './titan-menu.tsx'
import { titanTitle } from './view.ts'

const FIT = {
  othersFolded: 1,
  othersNameless: 2,
  hereNameless: 3,
  hereAlone: 4,
  titanNameless: 5,
}
const FEWEST_HIDDEN = 2
const SEGMENT_BUTTON = 'min-h-0 touch-none gap-1.5 rounded-none px-2 py-0 font-bold any-pointer-coarse:touch-auto'
const EXPANDED_TOUCH_TARGET = '-my-2.25 h-11 min-w-11 enabled:hover:bg-transparent'
const EDITED_SEGMENT = '[&_.input]:h-6 [&_.input]:w-auto! [&_.input]:min-w-24 [&_.input]:py-0! [&_.input]:whitespace-nowrap [&_.titan-name-note]:hidden'
const CORNER = 'absolute -top-1.5 -right-1.5'
const DRAGGED_SEGMENT = '[[data-drag-preview]_&]:rounded-full [[data-drag-preview]_&]:border [[data-drag-preview]_&]:border-line [[data-drag-preview]_&]:bg-surface'

interface PolisGroup {
  name: string
  icon?: string
  color?: string
  saved: boolean
  titans: TitanSummary[]
}

export interface NavigationSheet {
  open(): void
  expanded: boolean
  onlyWhenTitansHidden: boolean
}

interface Editing {
  titan: string
  pickIcon: boolean
}

interface SegmentActions {
  surface: string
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

type ChangeLooks = ({
  polis,
  icon,
  color,
}: {
  polis: string
  icon?: string
  color?: string
}) => void

export const titanWaiting = ({ titan }: { titan: TitanSummary }) =>
  titan.needsYou ?? titan.projects.reduce(
    (
      count,
      project,
    ) => count + project.needsYou,
    0,
  )

export function polisGroups({
  titans,
  poleis,
}: {
  titans: TitanSummary[]
  poleis: Record<string, Polis>
}): PolisGroup[] {
  const groups = new Map<string, PolisGroup>()

  const groupOf = ({ name }: { name: string }) => {
    const known = groups.get(name)

    if (known) {
      return known
    }

    const group = {
      name,
      icon: poleis[name]?.icon,
      color: poleis[name]?.color,
      saved: Object.hasOwn(
        poleis,
        name,
      ),
      titans: [],
    }
    groups.set(
      name,
      group,
    )

    return group
  }

  for (const titan of titans) {
    groupOf({ name: titan.polis ?? DEFAULT_POLIS }).titans.push(titan)
  }

  for (const name of Object.keys(poleis)) {
    groupOf({ name })
  }

  return [...groups.values()]
}

function PolisIcon({
  icon,
  size = ICON_SIZE.control,
}: {
  icon?: string
  size?: number
}) {
  return icon ? <span className="inline-flex text-muted group-data-current/polis:text-polis"><Icon name={polisIconId({ icon })} size={size} /></span> : null
}

const hiddenPoleis = ({ level }: { level: number }) => {
  const steps = level - FIT.titanNameless

  return steps > 0 ? steps + FEWEST_HIDDEN - 1 : 0
}

const mostFolded = ({ others }: { others: number }) => {
  const hidingSteps = Math.max(
    0,
    others - FEWEST_HIDDEN + 1,
  )
  const dropsOpenPolisHead = 1

  return FIT.titanNameless + hidingSteps + dropsOpenPolisHead
}

const waitingIn = ({ groups }: { groups: PolisGroup[] }) =>
  groups.flatMap(group => group.titans).reduce(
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
  const [
    fit,
    setFit,
  ] = useState({
    key,
    level: 0,
  })
  const level = fit.key === key ? fit.level : 0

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
      const overflows = !!element && element.scrollWidth > element.clientWidth

      if (overflows && level < most) {
        setFit({
          key,
          level: level + 1,
        })
      }
    },
    [
      key,
      level,
      most,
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
  polis,
  current,
  named,
  actions,
  sheet,
}: {
  titan: TitanSummary
  polis: string
  current: boolean
  named: boolean
  actions: SegmentActions
  sheet?: NavigationSheet
}) {
  const editing = actions.editing?.titan === titan.id ? actions.editing : undefined
  const fill = current ? 'bg-polis/18' : ''
  const navigation = current ? sheet : undefined
  const stopped = current && actions.stopped
  const name = stopped ? `${titanTitle(titan)}, stopped` : titanTitle(titan)
  const label = navigation ? `${name}: open navigation` : name
  const height = navigation ? EXPANDED_TOUCH_TARGET : 'h-full'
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
      scope: `titans:${polis}`,
      titan: titan.id,
    },
    disabledSort: !!editing,
    className: `${height} ${SEGMENT_BUTTON} ${DRAGGED_SEGMENT}`,
  })
  const segment = `titan-segment flex h-6.5 items-center border-l border-polis/30 last:rounded-r-full ${fill}`

  if (editing) {
    return (
      <span className={`${segment} px-1 ${EDITED_SEGMENT}`}>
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
      </span>
    )
  }

  return (
    <span className={segment}>
      <Button
        {...sortable}
        aria-current={current ? 'page' : undefined}
        aria-label={label}
        aria-haspopup={navigation ? 'dialog' : undefined}
        aria-expanded={navigation ? navigation.expanded : undefined}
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
          navigation.open()
        }}
      >
        <span className="inline-flex text-muted group-data-current/polis:text-polis"><Icon name={titan.icon ?? TITAN_MARK} size={ICON_SIZE.control} /></span>
        {named && <span className="titan-label whitespace-nowrap text-muted group-data-current/polis:text-ink">{titanTitle(titan)}</span>}
        {stopped && <span className="titan-stopped inline-flex text-gold"><Icon name="pause" size={ICON_SIZE.control} /></span>}
        <WaitingCount count={titanWaiting({ titan })} tone="polis" />
      </Button>
      {current && actions.stop && <span className="flex items-center pr-1 [&_.button]:size-5 [&_.button]:min-h-0 [&_.button]:rounded-full [&_.button]:p-0.5">{actions.stop}</span>}
    </span>
  )
}

function PolisHead({
  group,
  current,
  named,
  folded,
  corner,
  open,
  changeLooks,
}: {
  group: PolisGroup
  current: boolean
  named: boolean
  folded: boolean
  corner: boolean
  open({ titan }: { titan: string }): void
  changeLooks: ChangeLooks
}) {
  const waiting = waitingIn({ groups: [group] })
  const countPlace = corner ? CORNER : 'inline-flex'
  const changeable = current && group.saved
  const icon = changeable ? (
    <PolisLooks
      name={group.name}
      icon={group.icon}
      color={group.color}
      change={({
        icon: picked,
        color,
      }) => changeLooks({
        polis: group.name,
        icon: picked,
        color,
      })}
    />
  ) : <PolisIcon icon={group.icon} />
  const content = (
    <>
      {icon}
      {named && <span className="text-meta font-bold whitespace-nowrap text-muted group-data-current/polis:text-ink">{group.name}</span>}
      {folded && <span className={countPlace}><WaitingCount count={waiting} tone="polis" /></span>}
    </>
  )
  const shape = 'polis-head relative flex h-6.5 items-center gap-1.5 rounded-full px-2'
  const target = lastTitanIn({
    polis: group.name,
    titans: group.titans,
  })

  if (current || !target) {
    return <span className={shape}>{content}</span>
  }

  return (
    <Button
      className={`${shape} min-h-0 py-0`}
      aria-label={`${group.name}: open ${titanTitle(target)}`}
      onClick={() => open({ titan: target.id })}
    >{content}
    </Button>
  )
}

function PolisBadge({
  group,
  selected,
  level,
  headless,
  changeLooks,
  actions,
}: {
  group: PolisGroup
  selected?: string
  level: number
  headless: boolean
  changeLooks: ChangeLooks
  actions: SegmentActions
}) {
  const current = group.titans.some(titan => titan.id === selected)
  const folded = !current && level >= FIT.othersFolded
  const nameless = current ? level >= FIT.hereNameless : level >= FIT.othersNameless
  const named = !group.icon || !nameless
  const look = current ? 'border-polis bg-polis/7' : 'border-polis/30 bg-surface'
  const alone = current && level >= FIT.hereAlone
  const shown = alone ? group.titans.filter(titan => titan.id === selected) : group.titans
  const titansHidden = shown.length < group.titans.length
  const { navigation } = actions
  const sheet = titansHidden || !navigation.onlyWhenTitansHidden ? navigation : undefined
  const opensSheet = current && !!sheet
  const clip = folded || opensSheet ? '' : 'overflow-hidden'

  return (
    <div
      role="group"
      aria-label={`Polis ${group.name}`}
      data-current={current || undefined}
      className={`polis-badge group/polis flex flex-none items-center rounded-full border p-px ${polisTone(group)} ${look} ${clip}`}
    >
      {!(current && headless) && (
        <PolisHead
          group={group}
          current={current}
          named={named}
          folded={folded}
          corner={folded && level >= FIT.hereAlone}
          open={actions.open}
          changeLooks={changeLooks}
        />
      )}
      {!folded && (
        <SortGroup id={`polis-bar:${actions.surface}:${group.name}`} items={shown.map(titan => titan.id)}>
          {shown.map(titan => (
            <TitanSegment
              key={titan.id}
              titan={titan}
              polis={group.name}
              current={titan.id === selected}
              named={titan.id === selected ? level < FIT.titanNameless : level < FIT.hereNameless}
              actions={actions}
              sheet={sheet}
            />
          ))}
        </SortGroup>
      )}
    </div>
  )
}

function MorePoleis({
  groups,
  navigation,
}: {
  groups: PolisGroup[]
  navigation: NavigationSheet
}) {
  const waiting = waitingIn({ groups })
  const waitingWords = waiting > 0 ? `, ${waiting} waiting for you` : ''

  return (
    <Button
      // eslint-disable-next-line no-restricted-syntax -- As high as the poleis it stands beside in the bar.
      className="relative h-7.5 min-h-0 flex-none rounded-full border border-line bg-surface px-2 py-0 text-meta font-bold text-muted"
      aria-label={`${groups.length} more poleis${waitingWords}`}
      aria-haspopup="dialog"
      aria-expanded={navigation.expanded}
      onClick={({ currentTarget }) => {
        currentTarget.focus({ preventScroll: true })
        navigation.open()
      }}
    >+{groups.length}
      <span className={CORNER}><WaitingCount count={waiting} /></span>
    </Button>
  )
}

export function PolisBar({
  titans,
  poleis,
  selected,
  open,
  stop,
  stopped,
  create,
  changeLooks,
  navigation,
  surface,
  menu,
  rename,
}: {
  titans: TitanSummary[]
  poleis: Record<string, Polis>
  selected?: string
  open({ titan }: { titan: string }): void
  stop: ReactNode
  stopped: boolean
  create: ReactNode
  changeLooks: ChangeLooks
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
  const groups = polisGroups({
    titans,
    poleis,
  })
  const holdsSelected = ({ group }: { group: PolisGroup }) =>
    group.titans.some(titan => titan.id === selected)
  const selectedPolis = groups.find(group => holdsSelected({ group }))?.name
  useRememberLastTitan({
    polis: selectedPolis,
    titan: selected,
  })
  const menuTitan = place && titans.find(titan => titan.id === place.titan)

  const closeMenu = () => {
    place?.opener.focus({ preventScroll: true })
    setPlace(null)
  }

  const actions: SegmentActions = {
    surface,
    open,
    stop,
    stopped,
    navigation,
    openMenu: ({ place: next }) => setPlace(next),
    editing,
    rename,
    stopEditing: () => setEditing(undefined),
    taken: ({ titan: id }) => titans.filter(titan => titan.id !== id).map(titan => titan.name),
  }
  const others = groups.filter(group => group.name !== selectedPolis)
  const most = mostFolded({ others: others.length })
  const content = JSON.stringify([
    selected,
    groups.map(group => [
      group.name,
      group.icon,
      group.titans.map(titan => [
        titan.id,
        titan.name,
        titan.icon,
        titanWaiting({ titan }),
      ]),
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
  const hiddenCount = others.length >= FEWEST_HIDDEN ? hiddenPoleis({ level }) : 0
  const shownOthers = Math.max(
    0,
    others.length - hiddenCount,
  )
  const hidden = others.slice(shownOthers)
  const shown = groups.filter(group => !hidden.includes(group))

  return (
    <nav
      ref={ref}
      data-fit={level}
      data-sort-surface={`polis-bar:${surface}`}
      className="polis-bar flex min-w-0 flex-1 items-center gap-1.5 self-stretch overflow-hidden"
      aria-label="Titan navigation"
    >
      {shown.map(group => (
        <PolisBadge
          key={group.name}
          group={group}
          selected={selected}
          level={level}
          headless={level === most}
          changeLooks={changeLooks}
          actions={actions}
        />
      ))}
      {hidden.length > 0 && <MorePoleis groups={hidden} navigation={navigation} />}
      {create}
      {place && menuTitan && (
        <TitanMenu
          titan={menuTitan}
          at={place.at}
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
