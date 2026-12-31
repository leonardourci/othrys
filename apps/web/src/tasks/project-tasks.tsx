import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Card } from '#tasks/model.ts'
import { useRememberedScroll } from '#web-app/remembered-scroll.ts'
import { sessionViewKey } from '#web-app/session-view.ts'
import { Resize, type PanelSize } from '#web-shared/ui/resize.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { WhenSeen } from '#web-shared/ui/when-seen.tsx'
import { useProjectListSize } from './presentation.ts'

const OFF_BOARD_AT_ONCE = 40

interface RendersCard {
  render({ card }: { card: Card }): ReactNode
}

const cardsOf = ({
  items,
  render,
}: RendersCard & { items: Card[] }) =>
  items.map(card => <Fragment key={card.key}>{render({ card })}</Fragment>)

export function SubtaskList({ ...cards }: RendersCard & { items: Card[] }) {
  return <div data-scroll-content className="flex w-full flex-col gap-2">{cardsOf(cards)}</div>
}

export function ProjectTasks({
  titanId,
  column,
  onBoard,
  offBoard,
  openTasks,
  render,
}: RendersCard & {
  titanId: string
  column: string
  onBoard: Card[]
  offBoard: Card[]
  openTasks: string[]
}) {
  const {
    saved,
    save,
  } = useProjectListSize({ project: column })
  const [
    preview,
    setPreview,
  ] = useState<number | null>(null)
  const firstCardKey = onBoard[0]?.key ?? offBoard[0]?.key
  const hasCards = firstCardKey !== undefined
  const panelRef = useRef<HTMLDivElement>(null)
  const [
    minimum,
    setMinimum,
  ] = useState(0)

  const readMinimum = ({ panel }: { panel: HTMLElement }) => {
    const floor = parseFloat(getComputedStyle(panel).minHeight) || 0
    setMinimum(floor)

    return floor
  }

  useLayoutEffect(
    () => {
      const panel = panelRef.current

      if (!panel) {
        return
      }

      const measureMinimum = () => readMinimum({ panel })
      measureMinimum()
      const observer = new ResizeObserver(measureMinimum)
      observer.observe(panel)

      return () => observer.disconnect()
    },
    [hasCards],
  )
  const height = hasCards ? preview ?? saved : undefined

  const measure = ({ panel }: { panel: HTMLElement }): PanelSize => {
    const list = panel.querySelector<HTMLElement>('.project-list')!
    const floor = readMinimum({ panel })

    return {
      now: list.clientHeight,
      min: floor,
      max: Math.max(
        floor,
        innerHeight,
      ),
    }
  }

  const scroll = useRememberedScroll({
    key: sessionViewKey({
      scope: 'project',
      id: `${titanId}:${column}`,
      field: 'scroll',
    }),
  })
  const [
    room,
    setRoom,
  ] = useState(OFF_BOARD_AT_ONCE)

  return (
    <div ref={panelRef} className="relative not-max-phone:has-[[data-task]]:mb-3 not-max-phone:has-[[data-task]]:min-h-(--card-closed-height)" style={runtimeStyle({ projectListHeight: height === undefined ? undefined : `${height}px` })}>
      <div
        ref={scroll.ref}
        data-sort-surface={`tasks:${titanId}:${column}`}
        data-list-sized={height !== undefined}
        className="project-list max-h-project-list overflow-x-hidden overflow-y-auto"
      >
        <div data-scroll-content className="grid w-full grid-cols-cards items-stretch gap-2">
          {cardsOf({
            items: [
              ...onBoard,
              ...offBoard.filter((
                { id },
                index,
              ) => index < room || openTasks.includes(id)),
            ],
            render,
          })}
        </div>
        {offBoard.length > room && (
          <WhenSeen key={room} load={() => setRoom(room + OFF_BOARD_AT_ONCE)} />
        )}
      </div>
      {hasCards && (
        <Resize
          label="Resize project card list"
          edge="bottom"
          value={saved}
          min={minimum}
          measure={measure}
          onPreview={({ value }) => setPreview(value)}
          onCommit={({ value }) => save({ value })}
          onReset={() => save({})}
        />
      )}
    </div>
  )
}
