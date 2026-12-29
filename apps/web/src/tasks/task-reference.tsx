import { createContext, Fragment, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createStore, useStore, type StoreApi } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { InlineButton } from '#web-shared/ui/controls.tsx'
import { ReferenceBadge } from '#web-chat/reference-badge.tsx'
import { CHIP_SPACE, WORD_JOINER } from '#web-chat/draft.ts'
import { CHIP_SOURCE } from '#web-chat/message-selection.ts'

const stateIcons: Record<string, string> = {
  working: 'in_progress',
  'needs-you': 'needs_you',
  done: 'done',
  finished: 'check',
  waiting: 'parked',
  paused: 'parked',
  blocked: 'parked',
  stopped: 'parked',
  failed: 'parked',
  idle: 'parked',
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

interface TaskReferenceState {
  references?: Record<string, TaskReferenceData>
}

const emptyReferences = createStore<TaskReferenceState>(() => ({}))
const TaskReferences = createContext<{
  store: StoreApi<TaskReferenceState>
  openTask?: OpenTask
  names: Map<string, string>
  pattern?: RegExp
} | undefined>(undefined)
export const SavedTaskLabels = createContext(false)
export const OwnTask = createContext<string | undefined>(undefined)

function nameIndex({ titles }: { titles: string }) {
  const entries = JSON.parse(titles) as [string, string][]
  const names = new Map(entries.map(([id]) => [
    id,
    id,
  ]))
  const uniqueTitleIds = new Map<string, string | undefined>()

  for (const [
    id,
    title,
  ] of entries) {
    uniqueTitleIds.set(
      title,
      uniqueTitleIds.has(title) ? undefined : id,
    )
  }

  for (const [
    title,
    id,
  ] of uniqueTitleIds) {
    if (title && id !== undefined && !names.has(title)) {
      names.set(
        title,
        id,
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
  const [store] = useState(() => createStore<TaskReferenceState>(() => ({ references })))
  useLayoutEffect(
    () => {
      current.current = openTask
    },
    [openTask],
  )
  useLayoutEffect(
    () => {
      store.setState({ references })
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
        store,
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
  const own = useContext(OwnTask)

  if (!context?.pattern) {
    return text
  }

  return text.split(context.pattern).map((
    part,
    index,
  ) => {
    const id = index % 2 === 1 ? context.names.get(part) : undefined

    if (!id || id === own) {
      return <Fragment key={index}>{part}</Fragment>
    }

    return <span key={index} {...{ [CHIP_SOURCE]: part }}><TaskReference id={id} /></span>
  })
}

export function TaskReference({
  id,
  children,
  savedLabel,
  icon,
  openTask,
  className = '',
}: {
  id: string
  children?: ReactNode
  savedLabel?: string
  icon?: string
  openTask?: OpenTask
  className?: string
}) {
  const context = useContext(TaskReferences)
  const savedLabels = useContext(SavedTaskLabels)
  const reference = useStore(
    context?.store ?? emptyReferences,
    useShallow(({ references }: TaskReferenceState) => references && Object.hasOwn(
      references,
      id,
    ) ? references[id] : undefined),
  )
  const open = context ? context.openTask : openTask
  const savedTitle = savedLabels ? savedLabel : undefined
  const label = savedTitle ?? reference?.title ?? children ?? 'Unavailable task'
  const state = reference?.state ?? 'Unavailable'
  const icons = icon ? [icon] : [
    'task-card',
    taskStateIcon({ kind: reference?.kind }),
  ]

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
        icons={icons}
        className={`column-${reference?.column ?? 'custom'}`}
        data-kind="task"
      ><span className="task-reference-title">{label}</span>
      </ReferenceBadge>
      <span className="task-reference-space">{WORD_JOINER}{CHIP_SPACE}{WORD_JOINER}</span>
    </InlineButton>
  )
}
