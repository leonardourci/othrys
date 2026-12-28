import { useEffect, useSyncExternalStore } from 'react'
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

export function sameDefinition({
  left,
  right,
}: {
  left?: Schedule
  right: Schedule
}) {
  return left?.title === right.title && left.enabled === right.enabled
    && JSON.stringify(left.when) === JSON.stringify(right.when)
    && JSON.stringify(left.action) === JSON.stringify(right.action)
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

      return !!patch.schedule && sameDefinition({
        left: row?.schedule,
        right: patch.schedule,
      })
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

export function useSchedules({
  titanId,
  command,
  connected,
}: {
  titanId: string
  command: Command
  connected: boolean
}) {
  const resource = schedulesResource({ titanId })
  const snapshot = useSyncExternalStore(
    resource.subscribe,
    resource.snapshot,
  )
  useEffect(
    () => {
      if (connected) {
        void resource.refresh({
          command,
          name: 'schedule',
          args: [],
        })
      }
    },
    [
      resource,
      command,
      connected,
    ],
  )
  const mutate = ({
    patch,
    args,
  }: {
    patch: Patch
    args: string[]
  }) => resource.write({
    command,
    name: 'schedule',
    args: [
      '--id',
      patch.id,
      ...args,
    ],
    patch,
    targets: [patch.id],
    serial: patch.id,
  })

  return {
    ...snapshot,
    mutate,
  }
}
