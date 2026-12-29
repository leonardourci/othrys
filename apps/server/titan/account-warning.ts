import type { Decision, TitanState } from '#store/model.ts'
import { allowsAccount, titanLimit } from './limit.ts'
import { TITAN_CARD } from './identity.ts'
import { titanConfig } from './config.ts'
import { titanEvent } from './titan.ts'
import { accountWarningText } from './account-warning-text.ts'

export function decideAccountWarning({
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
  const limit = titanLimit({ titanId })
  const moved = asked !== undefined && running !== undefined && running !== ranBefore
    && !allowsAccount({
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
      id: `account-warning:${deliveryId}`,
      at,
      actor: 'othrys',
    },
    change: {
      type: 'titan.message',
      data: {
        action: 'send',
        titan: titan.id,
        text: accountWarningText({
          running,
          asked,
          name: limit.name,
        }),
      },
    },
  })
}
