import type { Decision, TitanState } from '#core/model.ts'
import { TITAN_CARD } from './identity.ts'
import { titanEvent } from './titan.ts'

export const decideChatLine = ({
  state,
  id,
  text,
  task,
}: {
  state: TitanState
  id: string
  text: string
  task?: string
}): Decision => titanEvent({
  state,
  cardId: TITAN_CARD,
  meta: {
    actor: 'othrys',
    at: new Date().toISOString(),
    id,
  },
  change: {
    type: 'titan.message',
    data: {
      action: 'worker',
      kind: 'divider',
      text,
      titan: state.config!.titan.id,
      ...(task === undefined ? {} : { task }),
    },
  },
})
