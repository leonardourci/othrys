import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { useEffect, useRef, useState } from 'react'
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
import type { ConfigurationError, ConfigurationField } from '#deslop/model.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { DisclosureChevron } from '#web-shared/ui/disclosure-chevron.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'
import { kindsOf, type ConfigurationDocument } from './configuration-commands.tsx'
import { errorsAt, FieldValue, Mistakes, NameList } from './configuration-field.tsx'

const DRAG_DISTANCE = 6
const EVERY_FILE = '**'

type Kind = Record<string, unknown>

const namesIn = ({ value }: { value: unknown }) => Array.isArray(value) ? value.map(String) : []

function whatRuns({ kind }: { kind: Kind }): string {
  const commands = namesIn({ value: kind.commands }).join(', ')
  const checks = namesIn({ value: kind.checks }).join(', ')

  return `${commands ? `runs ${commands}` : 'runs nothing'}${checks ? ` · waits for ${checks}` : ''}`
}

function KindBody({
  kind,
  fields,
  required,
  commands,
  pointer,
  errors,
  disabled,
  change,
  openJson,
}: {
  kind: Kind
  fields: Record<string, ConfigurationField>
  required: string[]
  commands: string[]
  pointer: string
  errors: ConfigurationError[]
  disabled: boolean
  change({ kind }: { kind: Kind }): void
  openJson(): void
}) {
  const set = ({
    name,
    value,
  }: {
    name: string
    value: unknown
  }) => change({
    kind: Object.fromEntries(Object.entries({
      ...kind,
      [name]: value,
    }).filter(([
      , kept,
    ]) => kept !== undefined)),
  })

  return (
    <dl className="m-0 grid grid-cols-kind gap-x-2 gap-y-2.5 px-3 pt-2.5 pb-3 max-phone:grid-cols-1 max-phone:gap-y-1">
      {Object.entries(fields).map(([
        name,
        field,
      ]) => {
        const label = field.title ?? name
        const items = field.items
        const value = kind[name] ?? field.default

        return (
          <div key={name} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="m-0 min-w-0 max-phone:mb-2">
              {items ? (
                <NameList
                  label={`${label} of ${String(kind.name)}`}
                  names={namesIn({ value })}
                  choices={name === 'commands' ? commands : items.choices}
                  other={name === 'match' || items['x-deslop-allow-other'] === true}
                  disabled={disabled}
                  change={({ names }) => set({
                    name,
                    value: names.length || required.includes(name) ? names : undefined,
                  })}
                />
              ) : (
                <FieldValue
                  label={`${label} of ${String(kind.name)}`}
                  field={field}
                  value={value}
                  disabled={disabled}
                  change={({ value: next }) => set({
                    name,
                    value: next === field.default ? undefined : next,
                  })}
                  openJson={openJson}
                />
              )}
              {field.type === 'boolean' && <span className="ml-2 text-muted">{field.description}</span>}
              <Mistakes
                errors={errorsAt({
                  errors,
                  pointer: `${pointer}/${name}`,
                })}
              />
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

function KindRow({
  id,
  open,
  toggle,
  remove,
  ...body
}: Parameters<typeof KindBody>[0] & {
  id: string
  open: boolean
  toggle(): void
  remove(): void
}) {
  const {
    kind,
    disabled,
    errors,
    pointer,
  } = body
  const name = String(kind.name ?? '')
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    isDragging,
  } = useSortable({
    id,
    disabled,
  })
  const wrong = errorsAt({
    errors,
    pointer,
  }).length > 0

  return (
    <li
      ref={setNodeRef}
      className={`border-t border-subtle bg-surface first:border-t-0 ${isDragging ? 'relative z-1 shadow-menu' : ''}`}
      style={runtimeStyle({ transform: transform ? `translateY(${transform.y}px)` : undefined })}
    >
      <div className={`flex items-center gap-1.5 px-1.5 ${open ? 'bg-raised' : ''}`}>
        <IconButton
          {...attributes}
          {...listeners}
          icon="grip"
          iconSize={ICON_SIZE.inline}
          size="small"
          className="cursor-grab touch-none"
          label={`Move ${name}`}
          disabled={disabled}
        />
        <Button
          className="min-w-0 flex-1 justify-start gap-2.5 px-1 text-left"
          aria-expanded={open}
          onClick={toggle}
        >
          <span className="flex min-w-0 flex-1 gap-2.5 max-phone:flex-col max-phone:gap-0">
            <b className={`w-28 shrink-0 truncate ${wrong ? 'text-red' : ''}`}>{name || 'No name'}</b>
            <span className="min-w-0 truncate text-muted">{whatRuns({ kind })}</span>
          </span>
          <DisclosureChevron expanded={open} />
        </Button>
        {open && (
          <IconButton
            icon="close"
            iconSize={ICON_SIZE.inline}
            size="small"
            label={`Remove ${name}`}
            disabled={disabled}
            onClick={remove}
          />
        )}
      </div>
      {open && <KindBody {...body} />}
    </li>
  )
}

export function KindsField({
  document,
  commands,
  field,
  errors,
  disabled,
  change,
  openJson,
}: {
  document: ConfigurationDocument
  commands: string[]
  field: ConfigurationField
  errors: ConfigurationError[]
  disabled: boolean
  change({ document }: { document: ConfigurationDocument }): void
  openJson(): void
}) {
  const kinds = kindsOf({ document })
  const ids = kinds.map((
    _,
    index,
  ) => `kind-${index}`)
  const [
    open,
    setOpen,
  ] = useState<number>()
  const [
    moving,
    setMoving,
  ] = useState(false)
  const list = useRef<HTMLOListElement>(null)
  useEffect(
    () => {
      if (!moving) {
        return
      }

      // KEEP: the window closes on an Escape that nobody took, and this one only puts the kind back.
      const keepWindow = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault()
        }
      }

      window.addEventListener(
        'keydown',
        keepWindow,
        true,
      )

      return () => window.removeEventListener(
        'keydown',
        keepWindow,
        true,
      )
    },
    [moving],
  )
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
  const save = ({ next }: { next: Kind[] }) => change({
    document: {
      ...document,
      kinds: next,
    },
  })

  const dropped = ({
    active,
    over,
  }: DragEndEvent) => {
    setMoving(false)

    if (over && over.id !== active.id) {
      const to = ids.indexOf(String(over.id))
      setOpen(undefined)
      save({
        next: arrayMove(
          kinds,
          ids.indexOf(String(active.id)),
          to,
        ),
      })
      list.current?.children[to]?.querySelector('button')?.focus()
    }
  }

  const add = () => {
    const last = kinds.at(-1)
    const catchesAll = namesIn({ value: last?.match }).includes(EVERY_FILE)
    const at = catchesAll ? kinds.length - 1 : kinds.length
    // eslint-disable-next-line othrys/disclosure-triggers -- Creation reveals the new item rather than toggling the old one.
    setOpen(at)
    save({
      next: kinds.toSpliced(
        at,
        0,
        {
          name: '',
          match: [],
          commands: [],
          checks: [],
        },
      ),
    })
  }

  return (
    <>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        accessibility={{ restoreFocus: false }}
        onDragStart={() => setMoving(true)}
        onDragCancel={() => setMoving(false)}
        onDragEnd={dropped}
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <ol ref={list} aria-label="Kinds of change" className="m-0 list-none overflow-hidden rounded-lg border border-line p-0">
            {kinds.map((
              kind,
              index,
            ) => (
              <KindRow
                key={ids[index]}
                id={ids[index]!}
                kind={kind}
                fields={field.items?.properties ?? {}}
                required={field.items?.required ?? []}
                commands={commands}
                pointer={`/kinds/${index}`}
                errors={errors}
                disabled={disabled}
                open={open === index}
                toggle={() => setOpen(disclosureValue({
                  current: open,
                  opened: index,
                  closed: undefined,
                }))}
                remove={() => {
                  setOpen(undefined)
                  save({
                    next: kinds.toSpliced(
                      index,
                      1,
                    ),
                  })
                }}
                change={({ kind: next }) => save({
                  next: kinds.with(
                    index,
                    next,
                  ),
                })}
                openJson={openJson}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      <Mistakes errors={errors.filter(({ path }) => path === '/kinds')} />
      <Button className="mt-1 -ml-2.25 text-muted" disabled={disabled} onClick={add}>
        <Icon name="plus" size={ICON_SIZE.inline} />Add a kind
      </Button>
    </>
  )
}
