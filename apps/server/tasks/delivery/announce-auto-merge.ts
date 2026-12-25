import { withWriter } from '#store/writer.ts'
import { OTHRYS_ACTOR } from '#titan/actors.ts'
import { titanConfig } from '#titan/config.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'

export const announceAutoMerge = ({
  titanId,
  task,
  url,
}: {
  titanId: string
  task: string
  url: string
}) => withWriter({
  titanId,
  fn: ({ writer }) => {
    const decision = titanEvent({
      state: writer.state,
      cardId: TITAN_CARD,
      meta: {
        id: `auto-merged:${url}`,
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
          text: `Merged ${url} by itself: every check was green and the project merges automatically.`,
        },
      },
    })

    if ('event' in decision) {
      writer.append({ event: decision.event })
    }
  },
})
