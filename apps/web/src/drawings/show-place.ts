import { createContext } from 'react'
import type { SentPlace } from '#chat/comment-message.ts'

export const ShowPlaceContext = createContext<
  (({
    place,
    words,
  }: {
    place: SentPlace
    words: string
  }) => void) | undefined
>(undefined)
