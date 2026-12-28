import type { Decision, TitanState } from '#store/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { titanEvent } from '#titan/titan.ts'

export const decideChatLine = ({
  state,
  id,
  text,
  task,
  quotaAccount,
  at = new Date().toISOString(),
}: {
  state: TitanState
  id: string
  text: string
  task?: string
  quotaAccount?: string
  at?: string
}): Decision => titanEvent({
  state,
  cardId: TITAN_CARD,
  meta: {
    actor: 'othrys',
    at,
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
      ...(quotaAccount === undefined ? {} : { quotaAccount }),
    },
  },
})
