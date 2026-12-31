import type { EventBase } from '#store/events.ts'

export const WIDTHS = [
  'computer',
  'phone',
] as const
export const SCHEMES = [
  'light',
  'dark',
] as const

export type Width = typeof WIDTHS[number]
export type Scheme = typeof SCHEMES[number]

export interface MadeFor {
  onlyOn?: Width
  onlyIn?: Scheme
}

interface DrawingVersion extends MadeFor {
  number: number
  digest: string
}

export interface Drawing {
  name: string
  title: string
  description?: string
  versions: (DrawingVersion & {
    at: string
    // KEEP: versions saved before 2026-12-31 do not say who put them up.
    by?: string
  })[]
  // KEEP: The newest version the owner looked at, or that was there when they last wrote on the task.
  seen?: number
}

export type DrawingEvent = EventBase & (
  | {
    type: 'task.drawing'
    data: {
      name: string
      title: string
      description?: string
      version: DrawingVersion
    }
  }
  | {
    type: 'task.drawings-pruned'
    data: Record<string, never>
  }
  | {
    type: 'task.drawing-seen'
    data: {
      name: string
      number: number
    }
  }
)
