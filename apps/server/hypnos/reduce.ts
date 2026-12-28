import type { Night, NightEvent } from './model.ts'

export function foldNight({ events }: { events: NightEvent[] }): Night | undefined {
  let night: Night | undefined
  const seen = new Set<string>()

  for (const event of events) {
    if (seen.has(event.id)) {
      continue
    }

    seen.add(event.id)

    if (event.type === 'started') {
      night ??= { ...event.night }
    } else if (night && !night.endedAt) {
      if (event.type === 'ended') {
        night = {
          ...night,
          endedAt: event.at,
          endReason: event.reason,
        }
      } else if (event.type === 'wake-changed') {
        night = {
          ...night,
          wakeAt: event.wakeAt,
          instructionVersion: night.instructionVersion + 1,
        }
      } else if (event.type === 'instructions') {
        night = {
          ...night,
          rules: event.rules,
          note: event.note,
          instructionVersion: night.instructionVersion + 1,
        }
      }
    }
  }

  return night
}
