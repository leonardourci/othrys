import { EVENT_VERSION } from './events.ts'
import type { TitanState } from './model.ts'

export function emptyTitan(): TitanState {
  return {
    v: EVENT_VERSION,
    seq: 0,
    cards: {},
    keys: {},
    eventIds: {},
    undone: {},
  }
}
