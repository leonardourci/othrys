import { titanExists } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { TITAN_CARD } from '#titan/identity.ts'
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

      writer.append({
        event: {
          v: 1,
          id,
          seq: writer.state.seq + 1,
          at: new Date().toISOString(),
          actor: 'othrys',
          cardId: TITAN_CARD,
          type: 'titan.wakes-observed',
          data: {
            checked: [],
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
          },
        },
      })

      return true
    },
  })
}
