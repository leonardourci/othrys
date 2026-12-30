import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type MouseEvent, type RefObject } from 'react'
import { useSessionView } from '#web-app/session-view.ts'
import type { Card } from '#tasks/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { ComposerField, type ComposerFieldHandle } from '#web-chat/composer-field.tsx'
import { hasPendingImage } from '#web-chat/draft.ts'
import { Button, Input } from '#web-shared/ui/controls.tsx'
import { CardSection } from './card-shell.tsx'
import { CardText } from './card-text.tsx'
import { useClickAway } from './click-away.ts'
import { DESCRIPTION_LIMIT_MESSAGE, descriptionExceedsLimit, INSTRUCTIONS_LABEL, taskDescription } from './description.ts'
import { editKey } from './task-view.ts'

interface TaskTextProps {
  titanId: string
  card: Card
  command: Command
  notify({ text }: { text: string }): void
}

interface Draft {
  from: string
  text: string
}

const IN_TEXT = 'a, button, summary, img, video, [role=button], [popover]'
const PLACEHOLDER = 'Describe the task…'
const CARET_ROOM = 12
const TITLE = 'text-ui leading-detail font-bold wrap-anywhere'

function useTextEdit({
  titanId,
  card,
  field,
  saved,
  save,
  notify,
}: Pick<TaskTextProps, 'titanId' | 'card' | 'notify'> & {
  field: 'title' | 'brief'
  saved: string
  save({ text }: { text: string }): Promise<unknown>
}) {
  const [
    draft,
    setDraft,
    view,
  ] = useSessionView<Draft | null>({
    key: editKey({
      titanId,
      id: card.id,
      field,
    }),
    initial: null,
  })
  const [
    saving,
    setSaving,
  ] = useState<string>()
  useEffect(
    () => setSaving(undefined),
    [saved],
  )

  const shown = saving ?? saved

  return {
    draft: draft?.text,
    shown,
    saving: saving !== undefined,
    start: () => setDraft({
      from: shown,
      text: shown,
    }),
    write: ({ text }: { text: string }) => setDraft({
      from: draft?.from ?? shown,
      text,
    }),
    cancel: () => setDraft(null),
    leave: ({ text }: { text: string }) => {
      const edited = view.snapshot()
      setDraft(null)

      if (!edited || text === edited.from || text === saved) {
        return
      }

      setSaving(text)
      save({ text }).catch((error: Error) => {
        setSaving(undefined)
        setDraft({
          from: saved,
          text,
        })
        notify({ text: error.message })
      })
    },
  }
}

function useEditFocus({
  editing,
  field,
  text,
}: {
  editing: boolean
  field(): HTMLElement | null | undefined
  text: RefObject<HTMLElement | null>
}) {
  const press = useRef<{
    x: number
    y: number
  }>(undefined)
  const starting = useRef(false)
  const returning = useRef(false)
  useLayoutEffect(
    () => {
      if (!editing) {
        if (returning.current) {
          returning.current = false
          text.current?.focus({ preventScroll: true })
        }

        return
      }

      const input = field()

      if (!input || !starting.current) {
        return
      }

      starting.current = false
      const at = press.current && document.caretPositionFromPoint?.(
        press.current.x,
        press.current.y,
      )
      input.focus({ preventScroll: true })

      if (input instanceof HTMLTextAreaElement) {
        const caret = at?.offsetNode === input ? at.offset : input.value.length
        input.setSelectionRange(
          caret,
          caret,
        )

        return
      }

      const selection = getSelection()

      if (at && input.contains(at.offsetNode)) {
        selection?.collapse(
          at.offsetNode,
          at.offset,
        )
      } else {
        selection?.selectAllChildren(input)
        selection?.collapseToEnd()
      }
    },
    [editing],
  )

  return {
    takeFocus: ({ event }: { event?: MouseEvent } = {}) => {
      starting.current = true
      press.current = event?.detail ? {
        x: event.clientX,
        y: event.clientY,
      } : undefined
    },
    returnFocus: () => {
      returning.current = true
    },
  }
}

function scrollToCaret({
  input,
  panel,
}: {
  input: HTMLElement
  panel: HTMLElement
}) {
  const selection = getSelection()
  const caret = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : undefined
  const { bottom } = caret?.height ? caret : input.getBoundingClientRect()
  const hidden = bottom + CARET_ROOM - panel.getBoundingClientRect().bottom

  if (hidden > 0) {
    panel.scrollTop += hidden
  }
}

export function TaskTitle({
  titanId,
  card,
  command,
  notify,
  ...props
}: TaskTextProps & HTMLAttributes<HTMLButtonElement>) {
  const input = useRef<HTMLTextAreaElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const {
    draft,
    shown,
    saving,
    start,
    write,
    cancel,
    leave,
  } = useTextEdit({
    titanId,
    card,
    field: 'title',
    saved: card.title,
    notify,
    save: ({ text }) => command({
      name: 'task',
      args: [
        'rename',
        card.id,
        '--title',
        text,
        '--event-id',
        crypto.randomUUID(),
      ],
    }),
  })
  const {
    takeFocus,
    returnFocus,
  } = useEditFocus({
    editing: draft !== undefined,
    field: () => input.current,
    text: button,
  })

  const close = () => {
    if (draft !== undefined) {
      leave({
        text: draft.replace(
          /\s+/g,
          ' ',
        ).trim() || card.title,
      })
    }
  }

  useClickAway({
    area: input,
    away: close,
  })

  if (draft === undefined) {
    return (
      <Button
        {...props}
        ref={button}
        className={`card-open -mx-1.75 -my-0.75 min-h-0 min-w-0 flex-1 cursor-text justify-start px-1.5 py-0.5 text-left whitespace-normal ${TITLE} ${saving ? 'text-muted' : ''}`}
        aria-description="Enter or Space edits the title"
        onClick={event => {
          takeFocus({ event })
          start()
        }}
      >{shown}
      </Button>
    )
  }

  return (
    <Input
      ref={input}
      className={`-mx-1.75 -my-0.75 w-auto min-w-0 flex-1 px-1.5 py-0.5 outline-none focus:border-gold-line ${TITLE}`}
      aria-label="Task title"
      value={draft}
      onChange={event => write({ text: event.target.value })}
      onBlur={close}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) {
          return
        }

        if (event.key === 'Enter') {
          event.preventDefault()
          returnFocus()
          event.currentTarget.blur()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          returnFocus()
          cancel()
        }
      }}
    />
  )
}

function blockedReason({ text }: { text: string }) {
  if (hasPendingImage({ text })) {
    return 'Images are still loading'
  }

  return descriptionExceedsLimit({ text }) ? DESCRIPTION_LIMIT_MESSAGE : undefined
}

export function TaskDescription({
  titanId,
  card,
  command,
  notify,
}: TaskTextProps) {
  const saved = card.brief ?? ''
  const area = useRef<HTMLDivElement>(null)
  const rest = useRef<HTMLDivElement>(null)
  const composer = useRef<ComposerFieldHandle>(null)
  const {
    draft,
    shown,
    saving,
    start,
    write,
    cancel,
    leave,
  } = useTextEdit({
    titanId,
    card,
    field: 'brief',
    saved,
    notify,
    save: ({ text }) => command({
      name: 'task',
      args: [
        'brief',
        card.id,
        `--brief=${text}`,
        '--event-id',
        crypto.randomUUID(),
      ],
    }),
  })
  const editing = draft !== undefined
  const {
    takeFocus,
    returnFocus,
  } = useEditFocus({
    editing,
    field: () => composer.current?.input,
    text: rest,
  })
  useEffect(
    () => {
      const input = composer.current?.input
      const panel = input?.closest<HTMLElement>('[role=tabpanel]')

      if (!editing || !input || !panel) {
        return
      }

      const keyboard = new ResizeObserver(() => scrollToCaret({
        input,
        panel,
      }))
      keyboard.observe(panel)

      return () => keyboard.disconnect()
    },
    [editing],
  )
  const blocked = draft === undefined ? undefined : blockedReason({ text: draft })

  const close = () => {
    if (draft === undefined) {
      return
    }

    if (blocked) {
      notify({ text: blocked })

      return
    }

    leave({ text: taskDescription({ text: draft }) })
  }

  useClickAway({
    area,
    away: close,
  })

  return (
    <CardSection heading={INSTRUCTIONS_LABEL}>
      <div ref={area}>
        {draft === undefined ? (
          <div
            ref={rest}
            role="group"
            tabIndex={0}
            aria-description="Enter edits the starting instructions"
            className={`-mx-2.25 -my-px cursor-text rounded-md border border-transparent px-2 hover:border-line ${saving || !shown.trim() ? 'text-muted' : ''}`}
            onClick={event => {
              const selecting = !getSelection()?.isCollapsed

              if (selecting || (event.target as Element).closest(IN_TEXT)) {
                return
              }

              event.stopPropagation()
              takeFocus({ event })
              start()
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' && event.target === event.currentTarget) {
                event.preventDefault()
                event.stopPropagation()
                takeFocus()
                start()
              }
            }}
          >
            <CardText card={card} text={shown.trim() ? shown : PLACEHOLDER} />
          </div>
        ) : (
          <ComposerField
            ref={composer}
            className="-mx-2.25 -my-px [&_.composer-text]:py-prose-card!"
            label={INSTRUCTIONS_LABEL}
            placeholder={PLACEHOLDER}
            value={draft}
            change={write}
            onKeyDown={({ event }) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                returnFocus()
                cancel()
              } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                event.stopPropagation()
                returnFocus()
                close()
              }
            }}
          />
        )}
        {blocked && <p className="muted small">{blocked}</p>}
      </div>
    </CardSection>
  )
}
