import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '#web-shared/ui/controls.tsx'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { focusAtEnd } from '#web-chat/composer-editable.ts'
import { composing } from '#web-shared/ime.ts'

export function SkyComposer({
  titan,
  children,
}: {
  titan: string
  children({ close }: { close(): void }): ReactNode
}) {
  const [
    expanded,
    setExpanded,
  ] = useState(false)
  const content = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  const wasExpanded = useRef(false)

  useLayoutEffect(
    () => {
      const collapsed = wasExpanded.current && !expanded
      wasExpanded.current = expanded

      if (collapsed) {
        trigger.current?.focus({ preventScroll: true })
      }

      if (!expanded) {
        return
      }

      const field = content.current?.querySelector<HTMLElement>('.composer-text')

      if (field) {
        focusAtEnd({
          field,
          preventScroll: true,
        })
      }
    },
    [expanded],
  )

  const close = () => setExpanded(false)

  return (
    <div
      className="hypnos-composer"
      onKeyDown={event => {
        if (expanded && event.key === 'Escape' && !composing({ event: event.nativeEvent }) && !event.defaultPrevented) {
          event.preventDefault()
          close()
        }
      }}
    >
      <Button
        ref={trigger}
        className="hypnos-composer-trigger"
        hidden={expanded}
        onClick={() => setExpanded(true)}
      >
        <Icon name="comments" size={ICON_SIZE.toolbar} /><span>Message {titan}…</span><Icon name="chevron_up" size={ICON_SIZE.badge} />
      </Button>
      <div ref={content} hidden={!expanded}>{children({ close })}</div>
    </div>
  )
}
