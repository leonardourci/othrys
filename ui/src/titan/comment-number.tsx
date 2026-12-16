import { COMMENT_BADGE_SIZE } from './comment-piles.ts'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'

export function CommentNumber({ number }: { number: number }) {
  return (
    <span
      className="comment-number inline-flex flex-none items-center justify-center rounded-full border border-gold-line bg-gold-fill px-1 py-0 text-meta leading-none text-gold-ink tabular-nums"
      style={runtimeStyle({
        minWidth: COMMENT_BADGE_SIZE,
        height: COMMENT_BADGE_SIZE,
      })}
      aria-hidden="true"
    >
      {number}
    </span>
  )
}
