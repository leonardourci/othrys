import { loadTitan } from '#core/store.ts'
import { until, type Titan } from './othrys.ts'

// The clock of the server's stall checks, and a wait for one Titan's checks: every Titan on the server reads the same clock.
export function stallClock({ now }: { now(): number }) {
  const checks = new Map<string, number>()

  return {
    stallNow: ({ titanId }: { titanId: string }) => {
      checks.set(
        titanId,
        (checks.get(titanId) ?? 0) + 1,
      )

      return now()
    },
    // After this, an alarm the clock calls for is in Titan's session: a check starts only once the one before it
    // saved what it found, and a saved alarm is waited for unless the helper or the owner has it.
    observeStallChecks: async ({ titan }: { titan: Titan }) => {
      const started = checks.get(titan.id) ?? 0
      await until({
        what: 'two stall checks of this Titan',
        check: () => (checks.get(titan.id) ?? 0) >= started + 2,
      })
      await until({
        what: 'Titan to hear every alarm the checks saved',
        check: () => {
          const {
            contextNotes = [],
            cards,
          } = loadTitan({ titanId: titan.id }).state

          return contextNotes.every(note => !note.wake || note.deliveries || note.helperAttempted || cards[note.task ?? '']?.needsYou)
        },
      })
    },
  }
}
