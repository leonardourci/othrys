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

// The one width or look a version was made for. Left out, it works in both and the owner can switch.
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
  versions: (DrawingVersion & { at: string })[]
  // KEEP: The newest version the owner looked at, or that was there when they last wrote on the task.
  seen?: number
}

export type DrawingEvent = EventBase & (
  | {
    type: 'task.drawing'
    data: {
      name: string
      title: string
      version: DrawingVersion
    }
  }
  | {
    type: 'task.drawing-seen'
    data: {
      name: string
      number: number
    }
  }
)
