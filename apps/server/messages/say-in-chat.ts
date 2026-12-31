import { withWriter } from '#store/writer.ts'
import { OTHRYS_ACTOR } from '#titan/actors.ts'
import { titanConfig } from '#titan/config.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'

// A line of Othrys itself in Titan's chat, for the owner to see. The same id is said once.
export const sayInChat = ({
  titanId,
  id,
  text,
  task,
}: {
  titanId: string
  id: string
  text: string
  task?: string
}) => withWriter({
  titanId,
  fn: ({ writer }) => {
    const decision = titanEvent({
      state: writer.state,
      cardId: TITAN_CARD,
      meta: {
        id,
        at: new Date().toISOString(),
        actor: OTHRYS_ACTOR,
      },
      change: {
        type: 'titan.message',
        data: {
          action: 'send',
          kind: 'routine',
          task,
          titan: titanConfig({
            state: writer.state,
            id: titanId,
          }).titan.id,
          text,
        },
      },
    })

    if ('event' in decision) {
      writer.append({ event: decision.event })
    }
  },
})
