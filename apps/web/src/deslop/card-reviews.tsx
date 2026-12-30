import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { useState } from 'react'
import type { PageReview } from '#deslop/model.ts'
import type { Card } from '#tasks/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { relativeTime } from '#web-tasks/brief.ts'
import { CardSection } from '#web-tasks/card-shell.tsx'
import { ReviewMark } from './review-mark.tsx'
import { ReviewWindow } from './review-window.tsx'
import { reviewLook } from './review-words.ts'

const ROW = 'justify-start gap-2 px-2 py-1.5 text-left'

function ReviewText({
  review,
  named,
}: {
  review: PageReview
  named: boolean
}) {
  const {
    text,
    detail,
  } = reviewLook({ review })

  return (
    <>
      <ReviewMark review={review} />
      <span className="min-w-0 truncate">
        {named && <span className="text-muted">{review.name} </span>}
        <b>{text}</b>
        {detail && <span className="text-muted">{` · ${detail}`}</span>}
      </span>
    </>
  )
}

function ReviewRow({
  review,
  named,
  now,
  open,
}: {
  review: PageReview
  named: boolean
  now: number
  open(): void
}) {
  if (!review.run) {
    return <p className={`m-0 flex items-center ${ROW}`}><ReviewText review={review} named={named} /></p>
  }

  return (
    <Button
      variant="surface"
      className={`w-full rounded-lg ${ROW}`}
      onClick={open}
    >
      <ReviewText review={review} named={named} />
      <span className="ml-auto shrink-0 text-meta text-muted">
        {relativeTime({
          at: review.at,
          now,
          compact: true,
        })}
      </span>
      <span className="shrink-0 text-muted"><Icon name="chevron_right" size={ICON_SIZE.inline} /></span>
    </Button>
  )
}

export function CardReviews({
  card,
  command,
  connected,
  now,
}: {
  card: Card
  command: Command
  connected: boolean
  now: number
}) {
  const [
    opened,
    setOpened,
  ] = useState<string>()
  const { reviews = [] } = card
  const shown = reviews.find(({ run }) => run !== undefined && run === opened)

  if (!reviews.length) {
    return null
  }

  return (
    <CardSection heading="Review" className="gap-1.5!">
      {reviews.map(review => (
        <ReviewRow
          key={review.run ?? review.name}
          review={review}
          named={reviews.length > 1}
          now={now}
          open={() => setOpened(disclosureValue({
            current: opened,
            opened: review.run,
            closed: undefined,
          }))}
        />
      ))}
      {shown?.run && (
        <ReviewWindow
          task={card.id}
          run={shown.run}
          review={shown}
          command={command}
          connected={connected}
          now={now}
          close={() => setOpened(undefined)}
        />
      )}
    </CardSection>
  )
}
