import type { Decision, TitanState } from '#store/model.ts'
import { inPolis, polisFor } from '#poleis/poleis.service.ts'
import { TITAN_CARD } from './identity.ts'
import { titanConfig } from './config.ts'
import { titanEvent } from './titan.ts'
import { polisWarningText } from './polis-warning-text.ts'

export function decidePolisWarning({
  state,
  titanId,
  running,
  ranBefore,
  deliveryId,
  at,
}: {
  state: TitanState
  titanId: string
  running?: string
  ranBefore?: string
  deliveryId: string
  at: string
}): Decision | undefined {
  const { titan } = titanConfig({
    state,
    id: titanId,
  })
  const asked = titan.agent?.account
  const limit = polisFor({ titanId })
  const moved = asked !== undefined && running !== undefined && running !== ranBefore
    && !inPolis({
      limit,
      account: asked,
    })

  if (!moved) {
    return undefined
  }

  return titanEvent({
    state,
    cardId: TITAN_CARD,
    meta: {
      id: `polis-warning:${deliveryId}`,
      at,
      actor: 'othrys',
    },
    change: {
      type: 'titan.message',
      data: {
        action: 'send',
        titan: titan.id,
        text: polisWarningText({
          running,
          asked,
          polis: limit.polis,
        }),
      },
    },
  })
}
