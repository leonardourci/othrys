import type { Decision, TitanEvent, TitanState } from '#store/model.ts'
import type { Meta } from '#cli/command-meta.ts'
import { TITAN_CARD } from './identity.ts'
import { titanEvent } from './titan.ts'

type Updates = Extract<TitanEvent, { type: 'titan.wakes-observed' }>['data']

// KEEP: The one way Othrys itself puts something in a Titan's updates.
export function queueUpdates({
  state,
  meta,
  items,
  checked = [],
}: {
  state: TitanState
  meta: Pick<Meta, 'id' | 'at'>
  items: Updates['items']
  checked?: Updates['checked']
}): Decision {
  return titanEvent({
    state,
    cardId: TITAN_CARD,
    meta: {
      ...meta,
      actor: 'othrys',
    },
    change: {
      type: 'titan.wakes-observed',
      data: {
        checked,
        items,
      },
    },
  })
}
