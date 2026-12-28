import { startsWithMissingAgent } from '#titan/agent-choice.ts'
import { commands } from '#cli/cli.ts'
import { titanConfig } from '#titan/config.ts'
import { titanIds } from '#store/home-migration.ts'
import { loadTitan } from '#store/store.ts'
import { CREATION_PREFIX, summarize, unreadableSummary } from './titan-summary.ts'
import { homeScoped } from '#store/paths.ts'
import type { TitanState } from '#store/model.ts'
import { readEvents } from '#store/event-log.ts'
import { withAsyncRegistryLock } from '#store/storage.ts'
import { pickName } from '#titan/titan-names.ts'
import { otherTitanNames } from '#titan/taken-names.ts'
import { inListOrder } from './titan-list-order.ts'
import { newTitansOfMove } from '#settings/poleis-move.ts'

export interface TitanProjectSummary {
  name: string
  path?: string
  live: number
  needsYou: number
}
export interface TitanSummary {
  needsYou?: number
  creationAttempt?: string
  identity?: string
  id: string
  name: string
  icon?: string
  // Position in the Titan list: the set position, else creation time in ms.
  order: number
  titan: string
  // Its agent is running a turn now; absent for a Titan whose agent Othrys does not run.
  working?: boolean
  projects: TitanProjectSummary[]
}

type Cached = {
  log: string
  summary: TitanSummary
}
const summaries = new Map<string, Cached>()

// Unreadable Titans remain reachable so opening one reports the error.
export function listTitans(): TitanSummary[] {
  return inListOrder({
    titans: titanIds().map(id => {
      let state: TitanState

      try {
        state = loadTitan({ titanId: id }).state
      } catch {
        return unreadableSummary({ id })
      }

      const key = homeScoped({ titanId: id })
      const revision = `${state.seq}:${state.projectsRevision ?? 0}`
      const known = summaries.get(key)

      if (known?.log === revision) {
        return known.summary
      }

      const summary = summarize({
        id,
        state,
      })
      summaries.set(
        key,
        {
          log: revision,
          summary,
        },
      )

      return summary
    }),
  })
}

const creationEventId = ({ attempt }: { attempt: string }) => `${CREATION_PREFIX}${attempt}`

export async function createTitan({
  name,
  icon,
  attempt,
  folders = [],
  accounts,
}: {
  name: string
  icon?: string
  attempt?: string
  folders?: string[]
  accounts?: string[]
}): Promise<string> {
  return withAsyncRegistryLock({
    fn: async () => {
      const ids = titanIds({ includeRemoved: true })
      const eventId = attempt ? creationEventId({ attempt }) : undefined

      if (eventId) {
        for (const id of ids) {
          const event = readEvents({
            titanId: id,
            limit: 1,
          })[0]

          if (event?.type === 'titan.configured' && event.id === eventId) {
            return id
          }
        }
      }

      const taken = new Set(ids)
      let n = taken.size + 1

      while (taken.has(`titan-${n}`)) {
        n++
      }

      const id = `titan-${n}`
      const args = [
        'create',
        id,
        '--actor',
        'web',
        ...(eventId ? [
          '--event-id',
          eventId,
        ] : []),
      ]

      // Without a name the CLI picks an unused Greek one.
      if (name) {
        args.push(
          '--name',
          name,
        )
      }

      if (icon) {
        args.push(
          '--icon',
          icon,
        )
      }

      if (folders.length) {
        args.push(
          '--folders',
          folders.join(','),
        )
      }

      if (accounts) {
        args.push(
          '--accounts',
          accounts.join(','),
        )
      }

      await commands.titan(args)

      return id
    },
  })
}

export async function editTitan({
  id,
  name,
  icon,
  position,
}: {
  id: string
  name?: string
  icon?: string
  position?: number
}): Promise<void> {
  const args = [
    'set',
    '--titan',
    id,
    '--actor',
    'web',
  ]

  if (name) {
    args.push(
      '--name',
      name,
    )
  }

  if (icon) {
    args.push(
      '--icon',
      icon,
    )
  }

  if (position !== undefined) {
    args.push(
      '--position',
      String(position),
    )
  }

  await commands.titan(args)
}

// The move to Titans gave these settings, but only a running home can make the Titan itself.
export async function createMovedTitans(): Promise<void> {
  const made = new Set(titanIds({ includeRemoved: true }))

  for (const [
    id,
    { name },
  ] of newTitansOfMove().filter(([id]) => !made.has(id))) {
    await commands.titan([
      'create',
      id,
      '--name',
      name ?? id,
      '--actor',
      'othrys',
    ])
  }
}

export async function settleNewTitans(): Promise<void> {
  await withAsyncRegistryLock({
    fn: async () => {
      for (const id of titanIds()) {
        const config = readableConfig({ id })

        if (!config) {
          continue
        }

        const isNamed = Boolean(config.name.trim()) && config.name !== id

        if (isNamed && !startsWithMissingAgent({ state: loadTitan({ titanId: id }).state })) {
          continue
        }

        const picked = isNamed ? undefined : pickName({ taken: otherTitanNames({ id }) })
        await commands.titan([
          'set',
          '--titan',
          id,
          ...picked ? [
            '--name',
            picked.name,
            '--icon',
            picked.icon,
          ] : [],
          '--actor',
          'othrys',
        ])
      }
    },
  })
}

function readableConfig({ id }: { id: string }) {
  try {
    return titanConfig({
      state: loadTitan({ titanId: id }).state,
      id,
    })
  } catch {
    return undefined
  }
}
