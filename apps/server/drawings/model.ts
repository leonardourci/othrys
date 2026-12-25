import type { EventBase } from '#store/events.ts'

interface DrawingVersion {
  number: number
  digest: string
}

export interface Drawing {
  name: string
  title: string
  versions: (DrawingVersion & { at: string })[]
}

export type DrawingEvent = EventBase & {
  type: 'task.drawing'
  data: {
    name: string
    title: string
    version: DrawingVersion
  }
}
