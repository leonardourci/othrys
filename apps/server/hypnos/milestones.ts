import { applyDecision } from '#store/decision.ts'
import { decideChatLine } from '#chat/chat-line.ts'
import { titanExists } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import type { SavedNight } from './model.ts'

export async function saveNightMilestones({
  saved,
  titanId,
}: {
  saved: SavedNight
  titanId: string
}) {
  if (!titanExists({ titanId })) {
    return false
  }

  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const transitions = [
        {
          state: 'start',
          at: saved.night.startedAt,
          text: 'Good night',
        },
      ]

      if (saved.night.endedAt) {
        transitions.push({
          state: 'end',
          at: saved.night.endedAt,
          text: 'Good morning',
        })
      }

      for (const transition of transitions) {
        const id = `hypnos-night:${saved.night.id}:${transition.state}:${titanId}`

        if (Object.hasOwn(
          writer.state.eventIds,
          id,
        )) {
          continue
        }

        applyDecision({
          writer,
          decision: decideChatLine({
            state: writer.state,
            id,
            text: transition.text,
            at: transition.at,
          }),
        })
      }
    },
  })

  return true
}
