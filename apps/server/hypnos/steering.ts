import { titanExists } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { appendNight } from './files.ts'
import type { Night, SavedNight } from './model.ts'

function nightNotice({ night }: { night: Night }): string {
  const change = night.endedAt
    ? `ended at ${night.endedAt}: ${night.endReason}`
    : `recorded instructions version ${night.instructionVersion}, with wake ${night.wakeAt}`

  return `Hypnos night ${night.id} ${change}. This is a recorded event. Follow only the current <othrys-hypnos> context, not a previous night's instructions. Keep ongoing work going.`
}

export async function queueNightNotice({
  saved,
  transition,
  titanId,
  current,
}: {
  saved: SavedNight
  transition: string
  titanId: string
  current(): boolean
}): Promise<void> {
  if (!titanExists({ titanId })) {
    return
  }

  const id = `hypnos:${saved.night.id}:${transition}:${titanId}`
  const queued = await withWriter({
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
                  detail: nightNotice({ night: saved.night }),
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

  if (!queued) {
    return
  }

  appendNight({
    saved,
    event: {
      v: 1,
      id: `notice-queued:${transition}:${titanId}`,
      type: 'notice-queued',
      at: new Date().toISOString(),
      recipients: [],
      transition,
      titanId,
    },
  })
}
