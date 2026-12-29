import type { HypnosMode } from './model.ts'
import type { SkyCoordinates } from './sky-time.ts'

export type HypnosPage = HypnosMode & {
  available: true
  epoch: string
  revision: number
  timeZone: string
  coordinates?: SkyCoordinates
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
