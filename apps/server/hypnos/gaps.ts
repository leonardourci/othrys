import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { log } from '#diagnostics/diagnostics.ts'
import { appendJournal } from '#store/journal.ts'
import { replaceFile } from '#store/storage.ts'
import { hypnosDir } from './paths.ts'
import type { Night } from './model.ts'

const CHECKPOINT_MS = 30_000
const MISSED_OBSERVATION_INTERVALS = 3
const gapSchema = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  reason: z.literal('No observations'),
})
const checkpointSchema = z.object({
  v: z.literal(1),
  nightId: z.uuid(),
  lastObservedAt: z.iso.datetime(),
  unknownBefore: z.boolean(),
})
type Gap = z.infer<typeof gapSchema>
type Checkpoint = z.infer<typeof checkpointSchema>

interface Observations {
  gaps: Gap[]
  checkpoint?: Checkpoint
  persistedAt?: string
  unknown: boolean
}

export function createNightObservations({ intervalMs }: { intervalMs: number }) {
  const gapThreshold = intervalMs * MISSED_OBSERVATION_INTERVALS
  const loaded = new Map<string, Observations>()
  const failures = new Set<string>()

  const warn = ({
    night,
    file,
    error,
  }: {
    night: Night
    file: string
    error: unknown
  }) => {
    if (failures.has(file)) {
      return
    }

    failures.add(file)
    log({
      level: 'warn',
      operation: 'hypnos.observations',
      name: night.id,
      file,
      error,
    })
  }

  const read = ({
    night,
    fresh = false,
  }: {
    night: Night
    fresh?: boolean
  }): Observations => {
    const existing = loaded.get(night.id)

    if (existing) {
      return existing
    }

    const dir = join(
      hypnosDir(),
      night.folder,
    )
    const state: Observations = {
      gaps: [],
      unknown: !fresh,
    }
    const history = join(
      dir,
      'observations.log',
    )

    if (existsSync(history)) {
      try {
        const text = readFileSync(
          history,
          'utf8',
        )

        for (const line of text.split('\n').filter(line => line.trim())) {
          try {
            const gap = gapSchema.parse(JSON.parse(line))

            if (gap.from >= gap.to || gap.from < night.startedAt) {
              throw new Error('Invalid observation bounds')
            }

            const repeated = state.gaps.some(previous => previous.from === gap.from
              && previous.to === gap.to)

            if (!repeated) {
              state.gaps.push(gap)
            }
          } catch (error) {
            state.unknown = true
            warn({
              night,
              file: history,
              error,
            })
          }
        }
      } catch (error) {
        warn({
          night,
          file: history,
          error,
        })
        state.unknown = true
      }
    }

    const path = join(
      dir,
      'runtime.json',
    )

    if (existsSync(path)) {
      try {
        const checkpoint = checkpointSchema.parse(JSON.parse(readFileSync(
          path,
          'utf8',
        )))

        if (checkpoint.nightId !== night.id || checkpoint.lastObservedAt < night.startedAt) {
          throw new Error('Observation checkpoint belongs to a different night')
        }

        state.checkpoint = checkpoint
        state.persistedAt = checkpoint.lastObservedAt
        state.unknown = checkpoint.unknownBefore || failures.has(history)
      } catch (error) {
        warn({
          night,
          file: path,
          error,
        })
        state.unknown = true
      }
    }

    loaded.set(
      night.id,
      state,
    )

    return state
  }

  const observe = ({
    night,
    fresh = false,
    force = false,
  }: {
    night: Night
    fresh?: boolean
    force?: boolean
  }): void => {
    const state = read({
      night,
      fresh,
    })
    const end = night.endedAt ?? new Date().toISOString()
    const bound = end < night.wakeAt ? end : night.wakeAt
    const previous = state.checkpoint?.lastObservedAt

    if (bound < night.startedAt || previous && bound < previous) {
      return
    }

    if (previous && Date.parse(bound) - Date.parse(previous) >= gapThreshold) {
      const gap: Gap = {
        from: previous,
        to: bound,
        reason: 'No observations',
      }

      if (!state.gaps.some(record => record.from === gap.from && record.to === gap.to)) {
        const file = join(
          hypnosDir(),
          night.folder,
          'observations.log',
        )

        try {
          appendJournal({
            path: file,
            entry: gap,
          })
          state.gaps.push(gap)
        } catch (error) {
          state.unknown = true
          warn({
            night,
            file,
            error,
          })
        }
      }
    }

    state.checkpoint = {
      v: 1,
      nightId: night.id,
      lastObservedAt: bound,
      unknownBefore: state.unknown,
    }

    const unchanged = state.persistedAt === bound
    const recent = state.persistedAt !== undefined
      && Date.parse(bound) - Date.parse(state.persistedAt) < CHECKPOINT_MS

    if (unchanged || !force && recent) {
      return
    }

    const file = join(
      hypnosDir(),
      night.folder,
      'runtime.json',
    )

    try {
      replaceFile({
        path: file,
        text: `${JSON.stringify(state.checkpoint)}\n`,
      })
      state.persistedAt = bound
    } catch (error) {
      state.unknown = true
      warn({
        night,
        file,
        error,
      })
    }
  }

  return {
    observe,
    view: ({ night }: { night: Night }) => {
      const state = read({ night })

      return {
        gaps: state.gaps.map(gap => ({ ...gap })),
        observationCoverage: state.unknown ? 'unknown' as const : 'recorded' as const,
        lastObservedAt: state.checkpoint?.lastObservedAt ?? null,
      }
    },
  }
}
