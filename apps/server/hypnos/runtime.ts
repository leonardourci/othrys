import { log } from '#diagnostics/diagnostics.ts'
import { holdAgentNotifications } from '#notifications/notifications.service.ts'
import { readNotifications } from '#notifications/files.ts'
import { createKeepAwake, type KeepAwakeHost } from './keep-awake.ts'
import { createNightObservations } from './gaps.ts'
import type { Night } from './model.ts'

export function createNightRuntime({
  restored,
  host,
  observationIntervalMs,
  changed,
}: {
  restored: Night[]
  host?: KeepAwakeHost
  observationIntervalMs: number
  changed?(): void
}) {
  const protection = createKeepAwake({
    ...host,
    changed,
  })
  const observations = createNightObservations({ intervalMs: observationIntervalMs })
  const observing = new Map(restored.map(night => [
    night.id,
    night,
  ]))
  const leased = new Set<string>()
  const holds = new Map<string, string | null>()
  const holdFailures = new Set<string>()

  const syncHold = ({
    workspaceId,
    until,
  }: {
    workspaceId: string
    until: string | null
  }) => {
    const failedBefore = holdFailures.has(workspaceId)
    const heldBefore = holds.get(workspaceId)

    try {
      const previous = readNotifications()?.holds[workspaceId]
      const unchanged = until === null ? previous === undefined : previous === until

      if (!unchanged) {
        holdAgentNotifications({
          workspaceId,
          until,
        })
      }

      holds.set(
        workspaceId,
        until,
      )
      holdFailures.delete(workspaceId)

      return failedBefore || heldBefore !== until
    } catch (error) {
      if (!holdFailures.has(workspaceId)) {
        holdFailures.add(workspaceId)
        log({
          level: 'warn',
          operation: 'hypnos.notifications',
          name: workspaceId,
          error,
        })
      }

      return !failedBefore
    }
  }

  return {
    hasFailedHolds: () => holdFailures.size > 0,
    reconcile: async ({
      nights,
      freshNightId,
      recoveredWorkspaces,
      retryProtection = false,
    }: {
      nights: Night[]
      freshNightId?: string
      recoveredWorkspaces: string[]
      retryProtection?: boolean
    }) => {
      let holdChanged = false
      let observationChanged = false

      for (const workspaceId of recoveredWorkspaces) {
        if (!nights.some(night => night.workspaceId === workspaceId)) {
          const changed = syncHold({
            workspaceId,
            until: null,
          })
          holdChanged = changed || holdChanged
        }
      }

      const known = new Set(nights.map(night => night.id))

      for (const nightId of observing.keys()) {
        if (!known.has(nightId)) {
          observing.delete(nightId)
        }
      }

      const active = new Set(nights.filter(night => !night.endedAt).map(night => night.id))

      for (const nightId of leased) {
        if (!active.has(nightId)) {
          await protection.release({ nightId })
          leased.delete(nightId)
        }
      }

      for (const night of nights) {
        const changed = syncHold({
          workspaceId: night.workspaceId,
          until: night.endedAt ? null : night.wakeAt,
        })
        holdChanged = changed || holdChanged

        if (!night.endedAt || observing.has(night.id)) {
          const fresh = night.id === freshNightId
          const before = fresh ? null : observations.view({ night })
          observations.observe({
            night,
            fresh,
            force: !!night.endedAt,
          })
          const after = observations.view({ night })
          const visibleChange = before !== null && (before.gaps.length !== after.gaps.length
            || before.observationCoverage !== after.observationCoverage)
          observationChanged = observationChanged || visibleChange
        }

        if (night.endedAt) {
          observing.delete(night.id)

          continue
        }

        observing.set(
          night.id,
          night,
        )

        if (!leased.has(night.id)) {
          await protection.acquire({ nightId: night.id })
          leased.add(night.id)
        }
      }

      if (retryProtection) {
        await protection.retry()
      }

      return holdChanged || observationChanged
    },
    view: ({
      night,
      workspaceId,
    }: {
      night?: Night
      workspaceId?: string
    }) => {
      const active = night !== undefined && !night.endedAt
      const failed = workspaceId !== undefined && holdFailures.has(workspaceId)
      const held = active && holds.get(night.workspaceId) === night.wakeAt
      let notificationHold: {
        state: 'held' | 'inactive' | 'unavailable'
        until?: string
      } = { state: 'inactive' }

      if (failed || active && !held) {
        notificationHold = { state: 'unavailable' }
      } else if (active) {
        notificationHold = {
          state: 'held',
          until: night.wakeAt,
        }
      }

      return {
        keepAwake: active ? protection.state() : { state: 'inactive' as const },
        notificationHold,
        ...(night ? observations.view({ night }) : {
          gaps: [],
          observationCoverage: 'unknown',
          lastObservedAt: null,
        }),
      }
    },
    close: async () => {
      for (const night of observing.values()) {
        observations.observe({
          night,
          force: true,
        })
      }

      await protection.close()
    },
  }
}
