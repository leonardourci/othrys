import type { HypnosMode, HypnosPeriod, ModeEvent } from './model.ts'

export function foldMode({ events }: { events: readonly ModeEvent[] }): HypnosMode {
  return modeHistory({ events }).mode
}

export function modeHistory({ events }: { events: readonly ModeEvent[] }) {
  const periods = new Map<string, HypnosPeriod>()
  const seen = new Set<string>()
  let mode: HypnosMode = {
    active: false,
    period: null,
  }

  for (const event of events) {
    if (seen.has(event.id)) {
      continue
    }

    seen.add(event.id)

    if (event.on) {
      if (event.periodId === null) {
        throw new Error('An active Hypnos period needs an ID')
      }

      if (mode.active) {
        if (event.periodId !== mode.period.id) {
          throw new Error('Hypnos already has an active period')
        }

        continue
      }

      if (periods.has(event.periodId)) {
        throw new Error('An ended Hypnos period cannot be reopened')
      }

      const period: HypnosPeriod = {
        id: event.periodId,
        startedAt: event.at,
      }
      periods.set(
        event.periodId,
        period,
      )
      mode = {
        active: true,
        period,
      }
    } else if (mode.active) {
      if (event.periodId !== mode.period.id) {
        throw new Error('The ending Hypnos period differs')
      }

      const period: HypnosPeriod = {
        ...mode.period,
        endedAt: event.at,
      }
      periods.set(
        period.id,
        period,
      )
      mode = {
        active: false,
        period,
      }
    }
  }

  return {
    mode,
    periods,
  }
}
