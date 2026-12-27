import { createContext } from 'react'
import { homeRoute } from '#documents/route.ts'

export interface ChatPlace {
  titanId: string
  task?: string
}

// KEEP: apart from the place, so a lost connection redraws only what waits for a file.
export const ChatConnectedContext = createContext(true)

// KEEP: an agent may write a path a moment before its file is there, so the page looks once more.
export const SECOND_LOOK_MS = 4000

export const ChatPlaceContext = createContext<ChatPlace | undefined>(undefined)

const writtenHomeNames = () => (document.querySelector<HTMLMetaElement>('meta[name=othrys-home]')?.content ?? '')
  .split(' ')
  .filter(Boolean)
  .map(decodeURIComponent)

export const chatRoute = ({
  path,
  place,
}: {
  path: string
  place?: ChatPlace
}): string | undefined => homeRoute({
  path,
  task: place?.task,
  homes: writtenHomeNames(),
})
