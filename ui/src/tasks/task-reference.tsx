import { createContext, Fragment, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { InlineButton } from '#web-shared/ui/controls.tsx'
import { ReferenceBadge } from '#web-titan/reference-badge.tsx'
import { CHIP_SPACE } from '#web-titan/draft.ts'
import { CHIP_SOURCE } from '#web-titan/message-selection.ts'

const stateIcons: Record<string, string> = {
  working: 'in_progress',
  'needs-you': 'needs_you',
  done: 'done',
  finished: 'check',
  stopped: 'parked',
  'not-started': 'queued',
}

export const taskStateIcon = ({ kind }: { kind?: string }) => stateIcons[kind ?? ''] ?? 'queued'

export interface TaskReferenceData {
  title: string
  state: string
  kind: string
  column?: string
}

type OpenTask = ({ id }: { id: string }) => void

// The value changes only when the ids and titles do. A status flip redraws the chips that show it, not every
// message that holds text: chips read their own data through read and subscribe.
const TaskReferences = createContext<{
  read({ id }: { id: string }): TaskReferenceData | undefined
  // eslint-disable-next-line othrys/object-params -- useSyncExternalStore owns the subscribe signature.
  subscribe(listener: () => void): () => void
  openTask?: OpenTask
  names: Map<string, string>
  pattern?: RegExp
} | undefined>(undefined)
export const SavedTaskLabels = createContext(false)

function nameIndex({ titles }: { titles: string }) {
  const entries = JSON.parse(titles) as [string, string][]
  const names = new Map(entries.map(([id]) => [
    id,
    id,
  ]))
  const byTitle = new Map<string, string[]>()

  for (const [
    id,
    title,
  ] of entries) {
    const matches = byTitle.get(title) ?? []
    matches.push(id)
    byTitle.set(
      title,
      matches,
    )
  }

  for (const [
    title,
    ids,
  ] of byTitle) {
    if (title && ids.length === 1 && !names.has(title)) {
      names.set(
        title,
        ids[0]!,
      )
    }
  }

  const literals = [...names.keys()].sort((
    a,
    b,
  ) => b.length - a.length || a.localeCompare(b))
    .map(name => name.replace(
      /[.*+?^${}()|[\]\\]/g,
      '\\$&',
    ))
  const pattern = literals.length ? new RegExp(
    `(?<![\\p{L}\\p{N}_-])(${literals.join('|')})(?![\\p{L}\\p{N}_-])`,
    'gu',
  ) : undefined

  return {
    names,
    pattern,
  }
}

export function TaskReferencesProvider({
  references,
  openTask,
  children,
}: {
  references?: Record<string, TaskReferenceData>
  openTask?: OpenTask
  children: ReactNode
}) {
  const parent = useContext(TaskReferences)
  const current = useRef(openTask)
  const store = useRef({
    references,
    listeners: new Set<() => void>(),
  }).current
  useLayoutEffect(
    () => {
      current.current = openTask
    },
    [openTask],
  )
  useLayoutEffect(
    () => {
      store.references = references

      for (const listener of store.listeners) {
        listener()
      }
    },
    [
      store,
      references,
    ],
  )
  const canOpen = openTask !== undefined
  const titles = references && JSON.stringify(Object.entries(references).map(([
    id,
    reference,
  ]) => [
    id,
    reference.title,
  ]))
  const value = useMemo(
    () => {
      if (titles === undefined) {
        return parent
      }

      return {
        ...nameIndex({ titles }),
        read: ({ id }: { id: string }) => store.references && Object.hasOwn(
          store.references,
          id,
        ) ? store.references[id] : undefined,
        // eslint-disable-next-line othrys/object-params -- useSyncExternalStore owns the subscribe signature.
        subscribe: (listener: () => void) => {
          store.listeners.add(listener)

          return () => {
            store.listeners.delete(listener)
          }
        },
        openTask: canOpen ? ({ id }: { id: string }) => current.current?.({ id }) : undefined,
      }
    },
    [
      titles,
      canOpen,
      parent,
      store,
    ],
  )

  return <TaskReferences.Provider value={value}>{children}</TaskReferences.Provider>
}

export function TaskReferenceText({ text }: { text: string }) {
  const context = useContext(TaskReferences)

  if (!context?.pattern) {
    return text
  }

  return text.split(context.pattern).map((
    part,
    index,
  ) => {
    const id = index % 2 === 1 ? context.names.get(part) : undefined

    return id ? <span key={index} {...{ [CHIP_SOURCE]: part }}><TaskReference id={id} /></span>
      : <Fragment key={index}>{part}</Fragment>
  })
}

const ignoreSubscription = () => () => {}

export function TaskReference({
  id,
  children,
  savedLabel,
  openTask,
  className = '',
}: {
  id: string
  children?: ReactNode
  savedLabel?: string
  openTask?: OpenTask
  className?: string
}) {
  const context = useContext(TaskReferences)
  const savedLabels = useContext(SavedTaskLabels)
  const reference = useSyncExternalStore(
    context?.subscribe ?? ignoreSubscription,
    () => context?.read({ id }),
  )
  const open = context ? context.openTask : openTask
  const savedTitle = savedLabels ? savedLabel : undefined
  const label = savedTitle ?? reference?.title ?? children ?? 'Unavailable task'
  const state = reference?.state ?? 'Unavailable'

  if (!context && !open) {
    return children
  }

  return (
    <InlineButton
      className={`button task-mention task-reference inline min-h-0 max-w-full rounded-none border-0 bg-transparent p-0 text-left align-baseline font-inherit wrap-anywhere whitespace-inherit text-inherit hover:bg-transparent aria-disabled:cursor-default aria-disabled:opacity-45 column-${reference?.column ?? 'custom'} ${className}`}
      data-task-ref={id}
      data-state={reference?.kind}
      disabled={!open}
      aria-label={reference ? `Open task ${reference.title}; ${state}` : undefined}
      onClick={() => open?.({ id })}
    >
      <span className="task-reference-space">{CHIP_SPACE}</span>
      <ReferenceBadge
        icons={[
          'task-card',
          taskStateIcon({ kind: reference?.kind }),
        ]}
        className={`column-${reference?.column ?? 'custom'}`}
        data-kind="task"
      ><span className="task-reference-title">{label}</span>
      </ReferenceBadge>
      <span className="task-reference-space">{CHIP_SPACE}</span>
    </InlineButton>
  )
}
