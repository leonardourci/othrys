import { useStore } from 'zustand'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as KeyEvent } from 'react'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import type { SendWay } from '#settings/model.ts'
import { DEFAULT_SETTINGS } from '#settings/settings.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { ThreadEntry } from '#chat/transcripts-read.ts'
import type { Command } from '#web-connection/connection.ts'
import { composing } from '#web-shared/ime.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { matchesShortcut, shortcutLabel } from '#web-shared/shortcuts.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { FloatingPanel } from '#web-shared/ui/floating-panel.tsx'
import { ContextMenu } from '#web-shared/ui/menu.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { useAnchoredPanel } from '#web-shared/ui/use-anchored-panel.ts'
import { useSharedSettings } from '#web-settings/shared-settings.ts'
import type { ChatDrafts } from './chat-drafts.ts'
import { commentReplySummary } from './chat.ts'
import { focusAtEnd } from './composer-editable.ts'
import { ComposerField, type ComposerFieldHandle } from './composer-field.tsx'
import { markdownText } from './markdown-text.ts'

const DRAG_DISTANCE = 6
const HELD = {
  stopped: 'send or resume',
  failed: 'after a failed turn',
}
const LEFT_WHILE_EDITED = 'That message was already sent or removed. Your edit is in the message box.'
const ROW_TARGET = '[data-queue-message]:not(:disabled)'
const ROW_STEPS: Record<string, number> = {
  ArrowDown: 1,
  ArrowUp: -1,
}

export const QUEUE_UNAVAILABLE = 'Only for agents Othrys runs'

const ENTER_KEY = '⏎'

export const OTHER_WAY: Record<SendWay, SendWay> = {
  now: 'queue',
  queue: 'now',
}

export const SEND_WAY: Record<SendWay, {
  name: string
  hint: string
}> = {
  now: {
    name: 'Send now',
    hint: 'joins the running turn',
  },
  queue: {
    name: 'Queue',
    hint: 'sends when this turn ends',
  },
}

export const sendWays = ({ enter }: { enter: SendWay }): SendWay[] => [
  enter,
  OTHER_WAY[enter],
]

export function useEnterWay(): SendWay {
  return useSharedSettings()?.enterWhileWorking ?? DEFAULT_SETTINGS.enterWhileWorking
}

export const sendKey = ({
  way,
  enter,
}: {
  way: SendWay
  enter: SendWay
}) => way === enter ? ENTER_KEY : shortcutLabel({ id: 'other-send' })

export const keySendWay = ({
  event,
  enter,
}: {
  event: KeyboardEvent
  enter: SendWay
}): SendWay =>
  matchesShortcut({
    id: 'other-send',
    event,
  }) ? OTHER_WAY[enter] : enter

export const waitsInQueue = ({
  entry,
  queued,
}: {
  entry: ThreadEntry
  queued: Set<string>
}) => queued.has(entry.replyId ?? entry.id)

interface QueuedMessage {
  id: string
  text: string
}

type QueueChange = { text: string } | { before: string } | 'last' | 'now' | 'remove'

const queuedLine = ({ text }: { text: string }) => commentReplySummary({ text })?.line
  ?? markdownText({ text }).replace(
    /\s+/g,
    ' ',
  )
    .trim()

function queueCommand({
  card,
  id,
  change,
}: {
  card: string
  id: string
  change: QueueChange
}) {
  const flags = {
    last: ['--last'],
    now: ['--now'],
    remove: ['--remove'],
  }
  let options: string[]

  if (typeof change === 'string') {
    options = flags[change]
  } else if ('text' in change) {
    options = [`--text=${change.text}`]
  } else {
    options = [
      '--before',
      change.before,
    ]
  }

  if (card !== TITAN_CARD) {
    return {
      name: 'task',
      args: [
        'queued',
        card,
        id,
        ...options,
      ],
    }
  }

  const args = change === 'remove' ? [
    'cancel',
    id,
  ] : [
    'queue',
    id,
    ...options,
  ]

  return {
    name: 'titan',
    args,
  }
}

export function SendWayItem({
  way,
  hint = SEND_WAY[way].hint,
  shortcut,
}: {
  way: SendWay
  hint?: string
  shortcut?: string
}) {
  return (
    <>
      <span className="flex min-w-0 flex-col">
        <span>{SEND_WAY[way].name}</span>
        <span className="text-meta text-muted">{hint}</span>
      </span>
      {shortcut && <span className="ml-auto pl-3 text-meta text-muted">{shortcut}</span>}
    </>
  )
}

export function SendControl({
  label,
  title,
  disabled,
  unavailable,
  send,
}: {
  label: string
  title: string
  disabled: boolean
  unavailable?: string
  send({ queue }: { queue: boolean }): void
}) {
  const touch = useTouch()
  const enter = useEnterWay()
  const control = useRef<HTMLDivElement>(null)
  const [
    menu,
    setMenu,
  ] = useState(false)
  const keyOf = ({ way }: { way: SendWay }) => touch ? undefined : sendKey({
    way,
    enter,
  })

  return (
    <div ref={control} className="composer-send ml-auto inline-flex shrink-0">
      <Button
        type="submit"
        variant="primary"
        aria-label={label}
        title={title}
        disabled={disabled}
        className="size-(--spacing-composer-control) min-h-(--spacing-composer-control) justify-center rounded-l-full rounded-r-none p-0"
      >
        <Icon name="send" size={ICON_SIZE.toolbar} />
      </Button>
      <Button
        variant="primary"
        aria-label="More ways to send"
        aria-haspopup="menu"
        aria-expanded={menu}
        disabled={disabled}
        className="h-(--spacing-composer-control) min-h-(--spacing-composer-control) rounded-l-none rounded-r-full border-l-gold-ink/20 px-1.5"
        onClick={() => setMenu(true)}
      >
        <span
          className="inline-flex transition-transform duration-base ease-ui data-open:rotate-180 motion-reduce:transition-none"
          data-open={menu || undefined}
        >
          <Icon name="chevron_up" size={ICON_SIZE.inline} />
        </span>
      </Button>
      {menu && (
        <ContextMenu label="Ways to send" anchor={control} close={() => setMenu(false)}>
          {sendWays({ enter }).map(way => {
            const off = way === 'queue' ? unavailable : undefined

            return (
              <Button key={way} disabled={!!off} onClick={() => send({ queue: way === 'queue' })}>
                <SendWayItem
                  way={way}
                  hint={off}
                  shortcut={off ? undefined : keyOf({ way })}
                />
              </Button>
            )
          })}
        </ContextMenu>
      )}
    </div>
  )
}

function QueueEdit({
  draft,
  setDraft,
  save,
  cancel,
}: {
  draft: string
  setDraft({ text }: { text: string }): void
  save({ text }: { text: string }): void
  cancel(): void
}) {
  const touch = useTouch()
  const field = useRef<ComposerFieldHandle>(null)
  const empty = !draft.trim()

  useEffect(
    () => {
      const input = field.current?.input

      if (input) {
        focusAtEnd({ field: input })
      }
    },
    [],
  )

  const keys = ({ event }: { event: KeyEvent<HTMLDivElement> }) => {
    if (composing({ event: event.nativeEvent })) {
      return
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      cancel()

      return
    }

    if (event.key === 'Enter' && !event.shiftKey && !touch) {
      event.preventDefault()

      if (!empty) {
        save({ text: draft })
      }
    }
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <ComposerField
        ref={field}
        label="Edit queued message"
        value={draft}
        change={setDraft}
        onKeyDown={keys}
      />
      <div className="flex justify-end gap-1">
        <Button onClick={cancel}>Cancel</Button>
        <Button variant="primary" disabled={empty} onClick={() => save({ text: draft })}>Save</Button>
      </div>
    </div>
  )
}

function QueueActions({
  run,
}: {
  run({ change }: { change: QueueChange }): Promise<boolean>
}) {
  return (
    <>
      <IconButton
        size="small"
        icon="send"
        iconSize={ICON_SIZE.inline}
        label="Send queued message now"
        onClick={() => void run({ change: 'now' })}
      />
      <IconButton
        size="small"
        icon="trash"
        iconSize={ICON_SIZE.inline}
        label="Remove queued message"
        onClick={() => void run({ change: 'remove' })}
      />
    </>
  )
}

function QueuedMessageLine({
  message,
  held = false,
  edit,
  run,
}: {
  message: QueuedMessage
  held?: boolean
  edit(): void
  run({ change }: { change: QueueChange }): Promise<boolean>
}) {
  const touch = useTouch()
  const [
    revealed,
    setRevealed,
  ] = useState(false)
  const showsActions = !touch || revealed
  const press = showsActions ? edit : () => setRevealed(true)

  return (
    <>
      <Button
        data-queue-message
        aria-expanded={touch ? revealed : undefined}
        className="min-h-6 min-w-0 flex-1 justify-start gap-1 px-1 py-0 text-left"
        onClick={press}
      >
        {held && <span className="shrink-0 text-muted">Held ·</span>}
        <span className="min-w-0 truncate">{queuedLine({ text: message.text })}</span>
      </Button>
      {showsActions && <QueueActions run={run} />}
    </>
  )
}

function QueueRow({
  message,
  rows,
  editing,
  draft,
  setDraft,
  edit,
  save,
  cancel,
  run,
}: {
  message: QueuedMessage
  rows: string[]
  editing: boolean
  draft: string
  setDraft({ text }: { text: string }): void
  edit(): void
  save({ text }: { text: string }): void
  cancel(): void
  run({ change }: { change: QueueChange }): Promise<boolean>
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    isDragging,
  } = useSortable({
    id: message.id,
    transition: null,
    // The list grows upwards, so a row that changes size also moves the rows above it.
    resizeObserverConfig: { updateMeasurementsFor: rows },
  })
  const shift = transform ? `0 ${transform.y}px` : undefined

  return (
    <li
      ref={setNodeRef}
      className="flex min-w-0 shrink-0 items-center gap-0.5 rounded-md bg-raised py-0.5 data-dragging:relative data-dragging:z-1 data-dragging:bg-hover data-editing:items-start"
      data-dragging={isDragging || undefined}
      data-editing={editing || undefined}
      style={runtimeStyle({ translate: shift })}
    >
      <IconButton
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        size="small"
        icon="grip"
        iconSize={ICON_SIZE.inline}
        label="Reorder queued message"
        className="cursor-grab touch-none"
      />
      {editing ? (
        <QueueEdit
          draft={draft}
          setDraft={setDraft}
          save={save}
          cancel={cancel}
        />
      ) : (
        <QueuedMessageLine message={message} edit={edit} run={run} />
      )}
    </li>
  )
}

function useRowsBelow({
  list,
  messages,
}: {
  list: HTMLOListElement | null
  messages: QueuedMessage[]
}) {
  const [
    below,
    setBelow,
  ] = useState(false)

  useLayoutEffect(
    () => {
      if (!list) {
        return
      }

      const measure = () => setBelow(list.scrollHeight - list.clientHeight - list.scrollTop > 1)
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(list)

      for (const row of list.children) {
        observer.observe(row)
      }

      list.addEventListener(
        'scroll',
        measure,
      )

      return () => {
        observer.disconnect()
        list.removeEventListener(
          'scroll',
          measure,
        )
      }
    },
    [
      list,
      messages,
    ],
  )

  return below
}

export function ComposerQueue({
  card,
  messages,
  held,
  drafts,
  command,
  notify,
}: {
  card: string
  messages: QueuedMessage[]
  held?: keyof typeof HELD
  drafts: ChatDrafts
  command: Command
  notify({ text }: { text: string }): void
}) {
  const listId = useId()
  const line = useRef<HTMLElement>(null)
  const summary = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [
    open,
    setOpen,
  ] = useState(false)
  const editing = useStore(drafts.queueEdit)
  const draft = editing?.text ?? ''
  const saving = Boolean(editing?.pending)
  const clearEdit = () => drafts.queueEdit.setState(
    null,
    true,
  )

  const startEdit = ({ message }: { message: QueuedMessage }) => {
    if (!drafts.queueEdit.getState()) {
      drafts.queueEdit.setState(
        {
          id: message.id,
          session: crypto.randomUUID(),
          original: message.text,
          text: message.text,
          nextSave: 0,
          acknowledged: 0,
          pending: 0,
        },
        true,
      )
    }
  }

  const changeEdit = ({ text }: { text: string }) => {
    const current = drafts.queueEdit.getState()

    if (current) {
      drafts.queueEdit.setState(
        {
          ...current,
          text,
        },
        true,
      )
    }
  }

  const [
    dragging,
    setDragging,
  ] = useState(false)
  const [
    list,
    setList,
  ] = useState<HTMLOListElement | null>(null)
  const several = messages.length > 1

  if (open && !several) {
    setOpen(false)
  }

  const edited = messages.find(message => message.id === editing?.id)

  useEffect(
    () => {
      if (!editing || edited) {
        return
      }

      clearEdit()

      const unconfirmed = editing.pending > 0

      if (draft.trim() && (draft !== editing.original || unconfirmed)) {
        drafts.setDraft({
          text: [
            drafts.read().text.trimEnd(),
            draft,
          ].filter(Boolean).join('\n\n'),
        })
        notify({ text: LEFT_WHILE_EDITED })
      }
    },
    [
      editing,
      edited,
    ],
  )

  const listShown = several && open
  const overlay = listShown || !!edited
  const below = useRowsBelow({
    list,
    messages,
  })
  const sensors = useSensors(
    useSensor(
      PointerSensor,
      { activationConstraint: { distance: DRAG_DISTANCE } },
    ),
    useSensor(
      KeyboardSensor,
      { coordinateGetter: sortableKeyboardCoordinates },
    ),
  )

  useAnchoredPanel({
    anchor: line,
    panel,
    open: overlay,
    fit: true,
  })

  useEffect(
    () => {
      if (listShown) {
        list?.querySelector<HTMLElement>(ROW_TARGET)?.focus()
      }
    },
    [
      listShown,
      list,
    ],
  )

  useEffect(
    () => {
      if (!listShown || edited) {
        return
      }

      const outside = (event: PointerEvent) => {
        if (!line.current?.contains(event.target as Node)) {
          setOpen(false)
        }
      }

      document.addEventListener(
        'pointerdown',
        outside,
      )

      return () => document.removeEventListener(
        'pointerdown',
        outside,
      )
    },
    [
      listShown,
      edited,
    ],
  )

  if (!messages.length) {
    return null
  }

  const ids = messages.map(message => message.id)
  const [first] = messages
  const countText = `${messages.length} ${held ? 'held' : 'queued'}`
  const summaryText = held
    ? `${countText} · ${HELD[held]}`
    : `${countText} · next: ${queuedLine({ text: first.text })}`

  const run = async ({
    id,
    change,
  }: {
    id: string
    change: QueueChange
  }) => {
    try {
      await command(queueCommand({
        card,
        id,
        change,
      }))

      return true
    } catch (error) {
      notify({ text: (error as Error).message })

      return false
    }
  }

  const save = async ({
    id,
    text,
  }: {
    id: string
    text: string
  }) => {
    const initial = drafts.queueEdit.getState()

    if (!initial || initial.id !== id) {
      return
    }

    const sequence = initial.nextSave + 1
    drafts.queueEdit.setState(
      {
        ...initial,
        nextSave: sequence,
        pending: initial.pending + 1,
      },
      true,
    )
    const accepted = await run({
      id,
      change: { text },
    })
    const current = drafts.queueEdit.getState()

    if (!current || current.session !== initial.session) {
      return
    }

    const pending = current.pending - 1
    const newer = accepted && sequence > current.acknowledged
    const original = newer ? text : current.original
    const acknowledged = newer ? sequence : current.acknowledged

    if (pending === 0 && acknowledged > 0 && current.text === original) {
      clearEdit()
    } else {
      drafts.queueEdit.setState(
        {
          ...current,
          original,
          acknowledged,
          pending,
        },
        true,
      )
    }
  }

  const closeList = () => {
    setOpen(false)
    summary.current?.focus()
  }

  const keys = ({ event }: { event: KeyEvent<HTMLElement> }) => {
    if (event.defaultPrevented || dragging) {
      return
    }

    if (event.key === 'Escape' && listShown) {
      event.preventDefault()
      event.stopPropagation()
      closeList()

      return
    }

    const step = ROW_STEPS[event.key]
    const targets = [...list?.querySelectorAll<HTMLElement>(ROW_TARGET) ?? []]
    const at = targets.indexOf(event.target as HTMLElement)

    if (step === undefined || at < 0) {
      return
    }

    event.preventDefault()
    targets[Math.min(
      Math.max(
        at + step,
        0,
      ),
      targets.length - 1,
    )]?.focus()
  }

  const dropped = ({
    active,
    over,
  }: DragEndEvent) => {
    setDragging(false)
    const id = String(active.id)

    if (!over || over.id === active.id) {
      return
    }

    const order = arrayMove(
      ids,
      ids.indexOf(id),
      ids.indexOf(String(over.id)),
    )
    const next = order[order.indexOf(id) + 1]

    void run({
      id,
      change: next ? { before: next } : 'last',
    })
  }

  const rows = (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={() => setDragging(true)}
      onDragCancel={() => setDragging(false)}
      onDragEnd={dropped}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ol
          ref={setList}
          id={listId}
          className="flex min-h-0 min-w-0 flex-col gap-0.5 overflow-y-auto data-more:mask-b-from-75%"
          aria-label="Queued messages"
          data-more={below && !edited || undefined}
        >
          {messages.map(message => (
            <QueueRow
              key={message.id}
              message={message}
              rows={ids}
              editing={editing?.id === message.id}
              draft={draft}
              setDraft={changeEdit}
              edit={() => {
                startEdit({ message })
              }}
              save={({ text }) => void save({
                id: message.id,
                text,
              })}
              cancel={() => clearEdit()}
              run={({ change }) => run({
                id: message.id,
                change,
              })}
            />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  )

  return (
    <section
      ref={line}
      className="composer-queue flex min-w-0 items-center border-b border-line pb-1"
      aria-label="Message queue"
      aria-busy={saving || undefined}

      onKeyDown={event => keys({ event })}
    >
      {overlay && (
        <FloatingPanel
          ref={panel}
          popover="manual"
          className="z-30 flex max-h-composer-viewport flex-col rounded-lg p-1"
        >
          {listShown ? rows : edited && (
            <QueueEdit
              draft={draft}
              setDraft={changeEdit}
              save={({ text }) => void save({
                id: edited.id,
                text,
              })}
              cancel={() => clearEdit()}
            />
          )}
        </FloatingPanel>
      )}
      <span className="sr-only" role="status">{countText}</span>
      {several ? (
        <Button
          ref={summary}
          aria-expanded={open}
          aria-controls={listShown ? listId : undefined}
          className="min-h-6 w-full min-w-0 justify-start gap-1.5 px-1 py-0 text-left text-muted"
          onClick={() => {
            if (!edited) {
              setOpen(shown => !shown)
            }
          }}
        >
          <Icon name="queued" size={ICON_SIZE.inline} />
          <span className="min-w-0 truncate">{summaryText}</span>
          <span
            className="ml-auto inline-flex transition-transform duration-base ease-ui data-open:rotate-180 motion-reduce:transition-none"
            data-open={open || undefined}
          >
            <Icon name="chevron_up" size={ICON_SIZE.inline} />
          </span>
        </Button>
      ) : (
        <ol className="flex min-w-0 flex-1" aria-label="Queued messages">
          <li className="flex min-w-0 flex-1 items-center gap-0.5">
            <span className="inline-flex shrink-0 pl-1 text-muted"><Icon name="queued" size={ICON_SIZE.inline} /></span>
            <QueuedMessageLine
              message={first}
              held={!!held}
              edit={() => {
                startEdit({ message: first })
              }}
              run={({ change }) => {
                if (change === 'remove') {
                  clearEdit()
                }

                return run({
                  id: first.id,
                  change,
                })
              }}
            />
          </li>
        </ol>
      )}
    </section>
  )
}
