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

  return {
    reconcile: async ({
      nights,
      freshNightId,
      retryProtection = false,
    }: {
      nights: Night[]
      freshNightId?: string
      retryProtection?: boolean
    }) => {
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
        if (!night.endedAt || observing.has(night.id)) {
          observations.observe({
            night,
            fresh: night.id === freshNightId,
            force: !!night.endedAt,
          })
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
    },
    view: ({ night }: { night?: Night }) => {
      const active = night !== undefined && !night.endedAt

      return {
        keepAwake: active ? protection.state() : { state: 'inactive' as const },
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
