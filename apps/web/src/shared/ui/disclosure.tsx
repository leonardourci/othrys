import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { RichText } from './rich-text.tsx'
import { Button } from './controls.tsx'

export { Disclosure } from './disclosure-control.tsx'

export function CollapsibleText({ text }: { text: string }) {
  const [
    expanded,
    toggleExpanded,
  ] = useDisclosure()
  const [
    overflowing,
    setOverflowing,
  ] = useState(false)
  const id = useId()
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
    <div className="collapsible-text in-[.card]:max-w-full in-[.card]:min-w-0">
      <div id={id} ref={preview} className={expanded ? undefined : 'text-preview line-clamp-3 max-h-disclosure text-chat leading-(--chat-line)'}><RichText text={text} /></div>
      {(overflowing || expanded) && (
        <Button
          className="show-more min-h-0 justify-self-start p-0 text-meta font-bold text-gold"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => toggleExpanded()}
        >
          {expanded ? 'Show less' : 'Show more'}
        </Button>
      )}
    </div>
  )
}
