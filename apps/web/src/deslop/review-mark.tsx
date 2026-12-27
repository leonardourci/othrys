import type { PageReview } from '#deslop/model.ts'
import { WorkingDots } from '#web-chat/streaming.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { reviewLook } from './review-words.ts'

export function ReviewMark({ review }: { review: PageReview }) {
  const {
    icon,
    tone,
  } = reviewLook({ review })

  return (
    <span className={`grid w-4.5 shrink-0 place-items-center ${tone}`}>
      {icon ? <Icon name={icon} size={ICON_SIZE.inline} /> : <WorkingDots />}
    </span>
  )
}
