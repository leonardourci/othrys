import type { EventBase } from '#store/events.ts'

interface DrawingVersion {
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
