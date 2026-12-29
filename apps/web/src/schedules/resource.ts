import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { Schedule } from '#schedules/model.ts'
import type { SchedulePage } from '#schedules/schedules.service.ts'
import type { Command } from '#web-connection/connection.ts'
import { createSettingsResource } from '#web-shared/settings-resource.ts'

interface Patch {
  id: string
  schedule?: Schedule
  enabled?: boolean
  deleted?: boolean
}

const resources = new Map<string, ReturnType<typeof createSchedules>>()

const DEFINITION = [
  'title',
  'enabled',
  'titanId',
  'when',
  'action',
] as const

export function changedFields({
  before,
  after,
}: {
  before?: Schedule
  after: Schedule
}): Partial<Schedule> {
  const same = ({ name }: { name: typeof DEFINITION[number] }) =>
    JSON.stringify(before?.[name]) === JSON.stringify(after[name])
  const changed = DEFINITION.filter(name => !same({ name }))

  return Object.fromEntries(changed.map(name => [
    name,
    after[name],
  ]))
}

function createSchedules({ titanId }: { titanId: string }) {
  return createSettingsResource<SchedulePage, Patch>({
    scope: `schedules:${titanId}`,
    read: ({ receipt }) => {
      if (Array.isArray(receipt.schedules)) {
        return {
          schedules: receipt.schedules as SchedulePage['schedules'],
          timezone: receipt.timezone as string,
          recent: receipt.recent as SchedulePage['recent'],
        }
      }
    },
    project: ({
      state,
      patch,
    }) => {
      if (!state) {
        return state
      }

      const prior = state.schedules.find(row => row.id === patch.id)

      if (patch.deleted) {
        return {
          ...state,
          schedules: state.schedules.filter(row => row.id !== patch.id),
          recent: state.recent.filter(run => run.scheduleId !== patch.id),
        }
      }

      const schedule = patch.schedule ?? prior?.schedule

      if (!schedule) {
        return state
      }

      const projected = {
        issue: undefined,
        nextRun: undefined,
        before: undefined,
        ...prior,
        id: patch.id,
        schedule: {
          ...schedule,
          enabled: patch.enabled ?? schedule.enabled,
        },
        runs: prior?.runs ?? [],
        timezone: state.timezone,
      }
      const schedules = prior
        ? state.schedules.map(row => row.id === patch.id ? projected : row)
        : [
          ...state.schedules,
          projected,
        ]

      return {
        ...state,
        schedules,
      }
    },
    represented: ({
      state,
      patch,
    }) => {
      const row = state.schedules.find(row => row.id === patch.id)

      if (patch.deleted) {
        return !row
      }

      if (patch.enabled !== undefined) {
        return row?.schedule?.enabled === patch.enabled
      }

      const missing = patch.schedule && changedFields({
        before: row?.schedule,
        after: patch.schedule,
      })

      return !!missing && !Object.keys(missing).length
    },
  })
}

function schedulesResource({ titanId }: { titanId: string }) {
  let resource = resources.get(titanId)

  if (!resource) {
    resource = createSchedules({ titanId })
    resources.set(
      titanId,
      resource,
    )
  }

  return resource
}

export function receiveSchedules({
  titanId,
  page,
}: {
  titanId: string
  page: SchedulePage
}) {
  schedulesResource({ titanId }).receive({ state: page })
}

// Every Titan's schedules in one list. An entry whose Titan is gone comes with each of them, so it is taken once.
export function useSchedules({
  titanId,
  titanIds,
  commandFor,
  connected,
}: {
  titanId: string
  titanIds: string[]
  commandFor({ id }: { id: string }): Command
  connected: boolean
}) {
  const key = titanIds.join(' ')
  const read = () => titanIds.map(id => schedulesResource({ titanId: id }).snapshot())
  const last = useRef(read())
  const subscribe = useCallback(
    // eslint-disable-next-line othrys/object-params -- React owns the subscription's signature.
    (listener: () => void) => {
      const stops = key.split(' ').map(id => schedulesResource({ titanId: id }).subscribe(listener))

      return () => stops.forEach(stop => stop())
    },
    [key],
  )
  const snapshots = useSyncExternalStore(
    subscribe,
    () => {
      const next = read()
      const same = next.length === last.current.length && next.every((
        snapshot,
        index,
      ) => snapshot === last.current[index])

      if (!same) {
        last.current = next
      }

      return last.current
    },
  )
  useEffect(
    () => {
      if (connected) {
        void schedulesResource({ titanId }).refresh({
          command: commandFor({ id: titanId }),
          name: 'schedule',
          args: ['--full'],
        })
      }
    },
    [
      titanId,
      commandFor,
      connected,
    ],
  )
  const mutate = ({
    owner,
    patch,
    args,
  }: {
    owner: string
    patch: Patch
    args: string[]
  }) => schedulesResource({ titanId: owner }).write({
    command: commandFor({ id: owner }),
    name: 'schedule',
    args: [
      '--id',
      patch.id,
      ...args,
      '--full',
    ],
    patch,
    targets: [patch.id],
    serial: patch.id,
  })
  const entries = useMemo(
    () => {
      const listed = snapshots.flatMap(({ view }) => view?.schedules ?? [])
      const byId = new Map(listed.map(entry => [
        entry.id,
        entry,
      ]))

      return [...byId.values()]
    },
    [snapshots],
  )

  return {
    loaded: snapshots.some(({ view }) => view),
    timezone: snapshots.find(({ view }) => view)?.view?.timezone,
    entries,
    intents: snapshots.flatMap(({ intents }) => intents),
    error: snapshots.find(({ error }) => error)?.error ?? '',
    mutate,
  }
}
