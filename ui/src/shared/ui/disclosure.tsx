import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { RichText } from './rich-text.tsx'
import { Button } from './controls.tsx'

export { Disclosure } from './disclosure-control.tsx'

type Control = {
  open?: undefined
  toggle?: undefined
} | {
  open: boolean
  toggle(): void
}

// preview: shown while folded, so the rest of text renders only once opened. open and toggle let a caller own the state.
export function CollapsibleText({
  text,
  preview: folded,
  open,
  toggle,
  measured,
  className = '',
}: {
  text: string
  preview?: string
  // Tells the caller whether the text folds away anything.
  measured?({ long }: { long: boolean }): void
  className?: string
} & Control) {
  const [
      own,
      setOwn,
    ] = useState(false), [
      overflowing,
      setOverflowing,
    ] = useState(false), id = useId()
  const expanded = open ?? own
  const flip = toggle ?? (() => setOwn(!own))
  const shown = expanded || folded === undefined ? text : folded
  const long = overflowing || shown !== text

  useEffect(
    () => measured?.({ long }),
    [
      measured,
      long,
    ],
  )
  const preview = useRef<HTMLDivElement>(null)

  useLayoutEffect(
    () => {
      const element = preview.current

      if (!element || expanded) {
        return
      }

      const measure = () => setOverflowing(element.scrollHeight > element.clientHeight + 1)
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(element)

      return () => observer.disconnect()
    },
    [
      text,
      expanded,
    ],
  )

  return (
    <div className={`collapsible-text in-[.card]:max-w-full in-[.card]:min-w-0 ${className}`}>
      <div id={id} ref={preview} className={expanded ? undefined : 'text-preview line-clamp-3 max-h-disclosure text-chat leading-(--chat-line)'}><RichText text={shown} /></div>
      {(long || expanded) && (
        <Button
          className="show-more min-h-0 justify-self-start p-0 text-meta font-semibold text-gold"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={flip}
        >
          {expanded ? 'Show less' : 'Show more'}
        </Button>
      )}
    </div>
  )
}
