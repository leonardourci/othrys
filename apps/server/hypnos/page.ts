import type { HypnosMode } from './model.ts'
import type { SkyCoordinates } from './sky-time.ts'

type HypnosPage = HypnosMode & {
  available: true
  epoch: string
  revision: number
  timeZone: string
  keepAwake: {
    state: 'inactive' | 'starting' | 'active' | 'unavailable' | 'failed'
    reason?: string
  }
}
export type HypnosPageState = HypnosPage | {
  available: false
  epoch: string
  revision: number
  error: string
}

export interface HypnosClock {
  now: number
  timeZone: string
  coordinates?: SkyCoordinates
}

export type { HypnosPeriod } from './model.ts'
export type { HypnosReport } from './records.ts'
