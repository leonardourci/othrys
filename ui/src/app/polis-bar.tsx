import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { TitanSummary } from '#core/server-titans.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import type { Polis } from '#poleis/poleis.service.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { polisIconId } from '#web-shared/ui/icons/identity.ts'
import { WaitingCount } from '#web-shared/ui/waiting-count.tsx'
import { PolisLooks, polisTone } from './polis-looks.tsx'
import { titanTitle } from './view.ts'

// The steps a crowded bar shrinks through, so it never scrolls and every polis keeps its badge.
const FIT = {
  othersFolded: 1,
  othersNameless: 2,
  hereNameless: 3,
  hereAlone: 4,
  titanNameless: 5,
}
const MOST_FOLDED = FIT.titanNameless

export interface PolisGroup {
  name: string
  icon?: string
  color?: string
  // In settings.json, so its icon and color can change; the default polis may be in none.
  saved: boolean
  titans: TitanSummary[]
}

// On a phone the bar has no room for a separate navigation button, so the Titan you are in opens the sheet.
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

// Poleis in the order of their first Titan in the Titan list, then the poleis no Titan is in yet.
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

// Shrinks the bar one step at a time until nothing overflows; a new width or new content starts again unfolded.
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
  current,
  named,
  open,
  stop,
  navigation,
}: {
  titan: TitanSummary
  current: boolean
  named: boolean
  open({ titan }: { titan: string }): void
  stop: ReactNode
  navigation?: PhoneNavigation
}) {
  const fill = current ? 'bg-polis/18' : ''
  const opensNavigation = current && navigation
  const label = opensNavigation ? `${titanTitle(titan)}: open navigation` : titanTitle(titan)

  return (
    <span className={`titan-segment flex h-6.5 items-center border-l border-polis/30 ${fill}`}>
      <Button
        className="h-full min-h-0 gap-1.5 rounded-none px-2 py-0 font-bold"
        aria-current={current ? 'page' : undefined}
        aria-label={label}
        aria-haspopup={opensNavigation ? 'dialog' : undefined}
        aria-expanded={opensNavigation ? navigation.expanded : undefined}
        onClick={({ currentTarget }) => {
          if (!opensNavigation) {
            open({ titan: titan.id })

            return
          }

          // WebKit does not focus a tapped button, and the sheet gives focus back to what had it.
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
  const first = group.titans[0]

  if (current || !first) {
    return <span className={shape}>{content}</span>
  }

  return (
    <Button
      className={`${shape} min-h-0 py-0`}
      aria-label={`${group.name}: open ${titanTitle(first)}`}
      onClick={() => open({ titan: first.id })}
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
}: {
  group: PolisGroup
  selected?: string
  level: number
  open({ titan }: { titan: string }): void
  stop: ReactNode
  changeLooks: ChangeLooks
  navigation?: PhoneNavigation
}) {
  const current = group.titans.some(titan => titan.id === selected)
  const folded = !current && level >= FIT.othersFolded
  const nameless = current ? level >= FIT.hereNameless : level >= FIT.othersNameless
  // A polis with no icon keeps its name, the only thing that tells it apart.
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
      {!folded && shown.map(titan => (
        <TitanSegment
          key={titan.id}
          titan={titan}
          current={titan.id === selected}
          named={titan.id === selected ? level < FIT.titanNameless : level < FIT.hereNameless}
          open={open}
          stop={stop}
          navigation={navigation}
        />
      ))}
    </div>
  )
}

// One badge per polis: its icon and name, then each of its Titans, with the stop of the Titan you are in.
export function PolisBar({
  titans,
  poleis,
  selected,
  open,
  stop,
  create,
  changeLooks,
  navigation,
}: {
  titans: TitanSummary[]
  poleis: Record<string, Polis>
  selected?: string
  open({ titan }: { titan: string }): void
  stop: ReactNode
  create: ReactNode
  changeLooks: ChangeLooks
  navigation?: PhoneNavigation
}) {
  const groups = polisGroups({
    titans,
    poleis,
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
        />
      ))}
      {create}
    </nav>
  )
}
