import { createContext } from 'react'
import type { SentPlace } from '#titan/comment-message.ts'

export const ShowPlaceContext = createContext<
  (({ place }: { place: SentPlace }) => void) | undefined
>(undefined)
