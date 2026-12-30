import { Fragment, useState, type ReactNode } from 'react'
import type { Card } from '#tasks/model.ts'
import { useRememberedScroll } from '#web-app/remembered-scroll.ts'
import { sessionViewKey } from '#web-app/session-view.ts'
import { WhenSeen } from '#web-shared/ui/when-seen.tsx'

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
    <div
      ref={scroll.ref}
      data-sort-surface={`tasks:${titanId}:${column}`}
      className="project-list max-h-project-list overflow-x-hidden overflow-y-auto max-phone:max-h-project-list-phone"
    >
      <div data-scroll-content className="grid w-full grid-cols-cards items-start gap-2">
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
  )
}
