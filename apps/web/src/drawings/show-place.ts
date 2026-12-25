import { createContext } from 'react'
import type { SentPlace } from '#chat/comment-message.ts'

export const ShowPlaceContext = createContext<
  (({ place }: { place: SentPlace }) => void) | undefined
>(undefined)
