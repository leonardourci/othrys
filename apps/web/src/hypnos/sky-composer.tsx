import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Button } from '#web-shared/ui/controls.tsx'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { focusAtEnd } from '#web-chat/composer-editable.ts'
import { composing } from '#web-shared/ime.ts'

export function revealSkyComposer({ composer }: { composer: HTMLElement }): boolean {
  const trigger = composer.closest('[data-hypnos-composer]')?.querySelector<HTMLElement>('.hypnos-composer-trigger')

  trigger?.focus({ preventScroll: true })

  const reachable = trigger && document.activeElement === trigger

  if (!reachable) {
    return false
  }

  trigger.click()

  return true
}

export function SkyComposer({
  titan,
  active,
  notes,
  children,
}: {
  titan: string
  active: boolean
  notes?: ReactNode
  children({ close }: { close?: () => void }): ReactNode
}) {
  const [
    expanded,
    toggleExpanded,
    closeExpanded,
  ] = useDisclosure({ initial: false })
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

      if (!active || !expanded) {
        return
      }

      const field = content.current?.querySelector<HTMLElement>('.composer .composer-text')

      if (field) {
        focusAtEnd({
          field,
          preventScroll: true,
        })
      }
    },
    [
      active,
      expanded,
    ],
  )

  const close = () => closeExpanded()

  return (
    <div
      className="hypnos-composer"
      data-hypnos-composer={active || undefined}
      onKeyDown={event => {
        if (active && expanded && event.key === 'Escape' && !composing({ event: event.nativeEvent }) && !event.defaultPrevented) {
          event.preventDefault()
          close()
        }
      }}
    >
      <Button
        ref={trigger}
        className="hypnos-composer-trigger"
        hidden={!active || expanded}
        onClick={() => toggleExpanded()}
      >
        <Icon name="comments" size={ICON_SIZE.toolbar} /><span>Message {titan}…</span><Icon name="chevron_up" size={ICON_SIZE.badge} />
      </Button>
      <div ref={content} className="hypnos-composer-content" hidden={active && !expanded}>
        {notes}
        {children({ close: active ? close : undefined })}
      </div>
    </div>
  )
}
