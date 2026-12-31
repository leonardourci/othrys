import type { ComputerUse } from '#computer/model.ts'
import type { HypnosPageState } from '#hypnos/page.ts'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import type { TitanSummary } from './server-titans.ts'
import type { PageState } from './page-state.ts'
import type { TitanQueue } from '#titan/wakes.ts'
import type { PageSettings } from '#settings/model.ts'
import type { UpgradeStatus } from '#upgrade/model.ts'
import type { MemoryFile } from '#memory/files.ts'
import type { PageDispatchDocument, TitanDispatchPage } from '#accounts/page-dispatch.ts'
import type { ModelNames } from '#agents/model-name.ts'
import type { PageAccounts } from '#accounts/usage.service.ts'
import type { NotificationPage } from '#notifications/model.ts'
import type { SocketCursor } from './socket-history.ts'
import type { SchedulePage } from '#schedules/schedules.service.ts'

import type { ComposerDraft } from '#chat/drafts/model.ts'

export interface TitanPage extends TitanDispatchPage {
  schedules?: SchedulePage
  drafts: Record<string, ComposerDraft>
  state: PageState
  queue: TitanQueue
}

export interface HomePage {
  hypnos?: HypnosPageState
  notifications?: NotificationPage
  titans: TitanSummary[]
  settings: {
    settings: PageSettings
    revision: number
  }
  upgrade: UpgradeStatus | null
  memory: MemoryFile[]
  accounts: PageAccounts
  dispatch: PageDispatchDocument
  modelNames: ModelNames
  hotMachines: string[]
  // Who controls a window of this computer, by Titan and task.
  computer: Record<string, ComputerUse>
  scopes: Record<string, TitanPage>
}

export interface PageChanges {
  set: Record<string, unknown>
  remove: string[]
  nested: Record<string, PageChanges>
}

export type HomeMessage =
  | {
    type: 'home.snapshot'
    cursor: SocketCursor
    home: HomePage
  }
  | {
    type: 'home.delta'
    cursor: SocketCursor
    changes: PageChanges
  }
  | {
    type: 'home.ready'
    cursor: SocketCursor
  }

const object = ({ value }: { value: unknown }): boolean =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function pageChanges({
  before,
  after,
}: {
  before: object
  after: object
}): PageChanges | undefined {
  const previous = before as Record<string, unknown>
  const current = after as Record<string, unknown>
  const set: Record<string, unknown> = Object.create(null)
  const remove = Object.keys(previous).filter(key => !Object.hasOwn(
    current,
    key,
  ))
  const nested: Record<string, PageChanges> = Object.create(null)

  for (const [
    key,
    value,
  ] of Object.entries(current)) {
    const owned = Object.hasOwn(
      previous,
      key,
    )
    const old = owned ? previous[key] : undefined

    if (owned && Object.is(
      old,
      value,
    )) {
      continue
    }

    if (object({ value: old }) && object({ value })) {
      const changes = pageChanges({
        before: old as Record<string, unknown>,
        after: value as Record<string, unknown>,
      })

      if (changes) {
        nested[key] = changes
      }
    } else if (JSON.stringify(old) !== JSON.stringify(value)) {
      set[key] = value
    }
  }

  if (!Object.keys(set).length && !remove.length && !Object.keys(nested).length) {
    return undefined
  }

  return {
    set,
    remove,
    nested,
  }
}

export function applyPageChanges<Value extends object>({
  before,
  changes,
}: {
  before: Value
  changes: PageChanges
}): Value {
  const next: Record<string, unknown> = {
    ...before,
    ...changes.set,
  }

  for (const key of changes.remove) {
    delete next[key]
  }

  for (const [
    key,
    patch,
  ] of Object.entries(changes.nested)) {
    const old = next[key]

    if (!Object.hasOwn(
      next,
      key,
    ) || !object({ value: old })) {
      throw new Error(`socket patch has no object at ${key}`)
    }

    next[key] = applyPageChanges({
      before: old as Record<string, unknown>,
      changes: patch,
    })
  }

  return next as Value
}

export type StartingPage = { starting: false } | {
  starting: true
  waitsFor?: string
  home: HomePage
  threads: Record<string, ThreadPage[]>
}
