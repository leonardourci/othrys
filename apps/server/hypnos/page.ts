import type { HypnosMode, HypnosPeriod } from './model.ts'
import type { HypnosReport } from './records.ts'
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

export interface HypnosDrawing {
  titanId: string
  taskId: string
  name: string
  title: string
  number: number
  digest: string
  at: string
}

export interface HypnosFact {
  kind: 'activity' | 'outcome' | 'merge' | 'wait' | 'schedule' | 'drawing' | 'link'
  titanId: string
  taskId: string
  title: string
  at: string
  text: string
  to?: string
  url?: string
}

export interface HypnosSummary {
  body: string
  actor: string
  at: string
  source: string
  revision: number
  drawings: HypnosDrawing[]
}

export type HypnosSummaryReceipt = {
  titanId: string
  period: HypnosPeriod
  summary: HypnosSummary | null
  source: string
  behind: boolean
  facts: HypnosFact[]
  reports: HypnosReport[]
  warnings: string[]
  drawings: HypnosDrawing[]
}

export type HypnosHistoryReceipt = {
  titanId: string
  periods: {
    period: HypnosPeriod
    summary: Omit<HypnosSummary, 'body' | 'drawings'> | null
    warnings: string[]
  }[]
}
