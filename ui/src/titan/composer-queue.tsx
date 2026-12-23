import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as KeyEvent } from 'react'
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
import type { ThreadEntry } from '#titan/transcripts-read.ts'
import type { Command } from '#web-app/connection.ts'
import { composing } from '#web-shared/ime.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { useTouch } from '#web-shared/screen.ts'
import { matchesShortcut, shortcutLabel } from '#web-shared/shortcuts.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ContextMenu } from '#web-shared/ui/menu.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { useSharedSettings } from '#web-settings/shared-settings.ts'
import { focusAtEnd } from './composer-editable.ts'
import { ComposerField, type ComposerFieldHandle } from './composer-field.tsx'

const DRAG_DISTANCE = 6
const HELD = {
  stopped: 'held until you send or resume',
  failed: 'held after a failed turn',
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
  handed?: boolean
}

type QueueChange = { text: string } | { before: string } | 'last' | 'now' | 'remove'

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
        {/* The menu opens above, so the chevron points up and turns down while it is open. */}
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
  text,
  save,
  cancel,
}: {
  text: string
  save({ text }: { text: string }): void
  cancel(): void
}) {
  const touch = useTouch()
  const field = useRef<ComposerFieldHandle>(null)
  const [
    draft,
    setDraft,
  ] = useState(text)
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
        change={({ text }) => setDraft(text)}
        onKeyDown={keys}
      />
      <div className="flex justify-end gap-1">
        <Button onClick={cancel}>Cancel</Button>
        <Button variant="primary" disabled={empty} onClick={() => save({ text: draft })}>Save</Button>
      </div>
    </div>
  )
}

function QueueRow({
  message,
  editing,
  edit,
  run,
}: {
  message: QueuedMessage
  editing: boolean
  edit({ editing }: { editing: boolean }): void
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
    disabled: message.handed,
    transition: null,
  })
  const locked = message.handed ? 'Already sent to the agent' : undefined
  const shift = transform ? `0 ${transform.y}px` : undefined

  const save = async ({ text }: { text: string }) => {
    if (await run({ change: { text } })) {
      edit({ editing: false })
    }
  }

  return (
    <li
      ref={setNodeRef}
      className="flex min-w-0 items-start gap-1 rounded-md bg-composer py-0.5 data-dragging:relative data-dragging:z-1 data-dragging:bg-raised"
      data-dragging={isDragging || undefined}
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
        disabled={message.handed}
        className="cursor-grab touch-none"
      />
      {editing ? (
        <QueueEdit
          text={message.text}
          save={save}
          cancel={() => edit({ editing: false })}
        />
      ) : (
        <>
          <div className="line-clamp-2 min-w-0 flex-1 pt-0.5 text-ui wrap-anywhere [&_p]:m-0">
            <RichText text={message.text} />
          </div>
          <IconButton
            size="small"
            icon="edit"
            iconSize={ICON_SIZE.inline}
            label="Edit queued message"
            title={locked}
            disabled={message.handed}
            onClick={() => edit({ editing: true })}
          />
          <IconButton
            size="small"
            icon="send"
            iconSize={ICON_SIZE.inline}
            label="Send queued message now"
            title={locked}
            disabled={message.handed}
            onClick={() => void run({ change: 'now' })}
          />
          <IconButton
            size="small"
            icon="trash"
            iconSize={ICON_SIZE.inline}
            label="Remove queued message"
            title={locked}
            disabled={message.handed}
            onClick={() => void run({ change: 'remove' })}
          />
        </>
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
  command,
  notify,
}: {
  card: string
  messages: QueuedMessage[]
  held?: keyof typeof HELD
  command: Command
  notify({ text }: { text: string }): void
}) {
  const [
    open,
    setOpen,
  ] = useState(true)
  const [
    editing,
    setEditing,
  ] = useState<string | null>(null)
  const [
    list,
    setList,
  ] = useState<HTMLOListElement | null>(null)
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

  if (!messages.length) {
    return null
  }

  const ids = messages.map(message => message.id)
  const why = held ? HELD[held] : 'after this turn'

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

  const dropped = ({
    active,
    over,
  }: DragEndEvent) => {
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

  return (
    <section className="composer-queue flex min-w-0 flex-col gap-1 border-b border-line pb-1.5" aria-label="Message queue">
      <div className="flex items-center gap-1.5 text-meta text-muted">
        <Icon name="queued" size={ICON_SIZE.inline} />
        <span className="min-w-0 truncate" role="status">{messages.length} queued · {why}</span>
        <IconButton
          size="small"
          icon={open ? 'chevron_up' : 'chevron_down'}
          iconSize={ICON_SIZE.inline}
          label="Show queued messages"
          aria-expanded={open}
          className="ml-auto"
          onClick={() => setOpen(shown => !shown)}
        />
      </div>
      {open && (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={dropped}>
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ol
              ref={setList}
              className="flex max-h-40 min-w-0 flex-col gap-0.5 overflow-y-auto data-editing:max-h-none data-more:mask-b-from-75%"
              aria-label="Queued messages"
              data-editing={editing !== null || undefined}
              data-more={below && editing === null || undefined}
            >
              {messages.map(message => (
                <QueueRow
                  key={message.id}
                  message={message}
                  editing={editing === message.id}
                  edit={({ editing: opened }) => setEditing(opened ? message.id : null)}
                  run={({ change }) => run({
                    id: message.id,
                    change,
                  })}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}
    </section>
  )
}
