import { titanExists } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { applyDecision } from '#store/decision.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { queueUpdates } from '#titan/queue-updates.ts'
import type { HypnosPeriod } from './model.ts'

export async function queueModeNotice({
  period,
  active,
  titanId,
  current,
}: {
  period: HypnosPeriod
  active: boolean
  titanId: string
  current(): boolean
}): Promise<boolean> {
  if (!titanExists({ titanId })) {
    return false
  }

  const state = active ? 'on' : 'off'
  const id = `hypnos:${period.id}:${state}:${titanId}`
  const at = active ? period.startedAt : period.endedAt!
  const detail = `Hypnos was turned ${state} for all Titans at ${at}. Period ${period.id}. Follow the current <othrys-hypnos> context and keep ongoing work going.`

  return withWriter({
    titanId,
    fn: ({ writer }) => {
      if (!current()) {
        return false
      }

      if (Object.hasOwn(
        writer.state.eventIds,
        id,
      )) {
        return true
      }

      const toldOfStart = Object.hasOwn(
        writer.state.eventIds,
        `hypnos:${period.id}:on:${titanId}`,
      )

      if (!active && !toldOfStart) {
        return true
      }

      applyDecision({
        writer,
        decision: queueUpdates({
          state: writer.state,
          meta: {
            id,
            at: new Date().toISOString(),
          },
          items: [
            {
              card: TITAN_CARD,
              episode: id,
              reason: {
                kind: 'instruction unread',
                detail,
              },
              checkOnce: true,
              mainOnly: true,
            },
          ],
        }),
      })

      return true
    },
  })
}
