import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { TitanSummary } from '#core/server-titans.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import type { Polis } from '#poleis/poleis.service.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { polisIconId } from '#web-shared/ui/icons/identity.ts'
import { SortGroup } from '#web-shared/ui/sortable.tsx'
import { useSortableProps } from '#web-shared/ui/sortable-chip.tsx'
import { WaitingCount } from '#web-shared/ui/waiting-count.tsx'
import { PolisLooks, polisTone } from './polis-looks.tsx'
import { lastTitanIn, useRememberLastTitan } from './polis-last-titan.ts'
import { titanTitle } from './view.ts'

const FIT = {
  othersFolded: 1,
  othersNameless: 2,
  hereNameless: 3,
  hereAlone: 4,
  titanNameless: 5,
}
const MOST_FOLDED = FIT.titanNameless
const SEGMENT_BUTTON = 'h-full min-h-0 touch-none gap-1.5 rounded-none px-2 py-0 font-bold any-pointer-coarse:touch-auto'
const DRAGGED_SEGMENT = '[[data-drag-preview]_&]:rounded-full [[data-drag-preview]_&]:border [[data-drag-preview]_&]:border-line [[data-drag-preview]_&]:bg-surface'

export interface PolisGroup {
  name: string
  icon?: string
  color?: string
  saved: boolean
  titans: TitanSummary[]
}

export interface PhoneNavigation {
  open(): void
  expanded: boolean
}

export type ChangeLooks = ({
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

export function PolisIcon({
  icon,
  size = ICON_SIZE.control,
}: {
  icon?: string
  size?: number
}) {
  return icon ? <span className="inline-flex text-muted group-data-current/polis:text-polis"><Icon name={polisIconId({ icon })} size={size} /></span> : null
}

function useFitLevel({ content }: { content: string }) {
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

      if (overflows && level < MOST_FOLDED) {
        setFit({
          key,
          level: level + 1,
        })
      }
    },
    [
      key,
      level,
    ],
  )

  return {
    ref,
    level,
  }
}

function TitanSegment({
  titan,
  polis,
  current,
  named,
  open,
  stop,
  navigation,
}: {
  titan: TitanSummary
  polis: string
  current: boolean
  named: boolean
  open({ titan }: { titan: string }): void
  stop: ReactNode
  navigation?: PhoneNavigation
}) {
  const fill = current ? 'bg-polis/18' : ''
  const opensNavigation = current && navigation
  const label = opensNavigation ? `${titanTitle(titan)}: open navigation` : titanTitle(titan)
  const sortable = useSortableProps({
    item: {
      id: titan.id,
      kind: 'titan',
      scope: `titans:${polis}`,
      titan: titan.id,
    },
    disabledSort: false,
    // The drag preview copies this button alone, so there it draws its own pill.
    className: `${SEGMENT_BUTTON} ${DRAGGED_SEGMENT}`,
  })

  return (
    <span className={`titan-segment flex h-6.5 items-center border-l border-polis/30 ${fill}`}>
      <Button
        {...sortable}
        aria-current={current ? 'page' : undefined}
        aria-label={label}
        aria-haspopup={opensNavigation ? 'dialog' : undefined}
        aria-expanded={opensNavigation ? navigation.expanded : undefined}
        onClick={({ currentTarget }) => {
          if (!opensNavigation) {
            open({ titan: titan.id })

            return
          }

          currentTarget.focus({ preventScroll: true })
          navigation.open()
        }}
      >
        <span className="inline-flex text-muted group-data-current/polis:text-polis"><Icon name={titan.icon ?? TITAN_MARK} size={ICON_SIZE.control} /></span>
        {named && <span className="titan-label whitespace-nowrap text-muted group-data-current/polis:text-ink">{titanTitle(titan)}</span>}
        <WaitingCount count={titanWaiting({ titan })} tone="polis" />
      </Button>
      {current && <span className="flex items-center pr-1 [&_.button]:size-5 [&_.button]:min-h-0 [&_.button]:rounded-full [&_.button]:p-0.5">{stop}</span>}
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
  const waiting = group.titans.reduce(
    (
      count,
      titan,
    ) => count + titanWaiting({ titan }),
    0,
  )
  const countPlace = corner ? 'absolute -top-1.5 -right-1.5' : 'inline-flex'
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
  open,
  stop,
  changeLooks,
  navigation,
  surface,
}: {
  group: PolisGroup
  selected?: string
  level: number
  open({ titan }: { titan: string }): void
  stop: ReactNode
  changeLooks: ChangeLooks
  navigation?: PhoneNavigation
  surface: string
}) {
  const current = group.titans.some(titan => titan.id === selected)
  const folded = !current && level >= FIT.othersFolded
  const nameless = current ? level >= FIT.hereNameless : level >= FIT.othersNameless
  const named = !group.icon || !nameless
  const look = current ? 'border-polis bg-polis/7' : 'border-polis/30 bg-surface'
  const clip = folded ? '' : 'overflow-hidden'
  const alone = current && level >= FIT.hereAlone
  const shown = alone ? group.titans.filter(titan => titan.id === selected) : group.titans

  return (
    <div
      role="group"
      aria-label={`Polis ${group.name}`}
      data-current={current || undefined}
      className={`polis-badge group/polis flex flex-none items-center rounded-full border p-px ${polisTone(group)} ${look} ${clip}`}
    >
      <PolisHead
        group={group}
        current={current}
        named={named}
        folded={folded}
        corner={folded && level >= FIT.hereAlone}
        open={open}
        changeLooks={changeLooks}
      />
      {!folded && (
        // One sort group per polis, so a drag reorders Titans only inside their own polis.
        <SortGroup id={`polis-bar:${surface}:${group.name}`} items={shown.map(titan => titan.id)}>
          {shown.map(titan => (
            <TitanSegment
              key={titan.id}
              titan={titan}
              polis={group.name}
              current={titan.id === selected}
              named={titan.id === selected ? level < FIT.titanNameless : level < FIT.hereNameless}
              open={open}
              stop={stop}
              navigation={navigation}
            />
          ))}
        </SortGroup>
      )}
    </div>
  )
}

export function PolisBar({
  titans,
  poleis,
  selected,
  open,
  stop,
  create,
  changeLooks,
  navigation,
  surface,
}: {
  titans: TitanSummary[]
  poleis: Record<string, Polis>
  selected?: string
  open({ titan }: { titan: string }): void
  stop: ReactNode
  create: ReactNode
  changeLooks: ChangeLooks
  navigation?: PhoneNavigation
  surface: string
}) {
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
  ])
  const {
    ref,
    level,
  } = useFitLevel({ content })

  return (
    <nav
      ref={ref}
      data-fit={level}
      data-sort-surface={`polis-bar:${surface}`}
      className="polis-bar flex min-w-0 flex-1 items-center gap-1.5 self-stretch overflow-hidden"
      aria-label="Titan navigation"
    >
      {groups.map(group => (
        <PolisBadge
          key={group.name}
          group={group}
          selected={selected}
          level={level}
          open={open}
          stop={stop}
          changeLooks={changeLooks}
          navigation={navigation}
          surface={surface}
        />
      ))}
      {create}
    </nav>
  )
}
