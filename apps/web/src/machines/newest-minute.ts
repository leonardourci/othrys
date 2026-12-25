import { useEffect, useState } from 'react'
import { MINUTE_MS, type RangeId } from './ranges.ts'

export const minuteNow = () => Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS

export function useNewestMinute({ range }: { range: RangeId }): number {
  const [
    newest,
    setNewest,
  ] = useState(minuteNow)
  const moves = range !== 'all'

  useEffect(
    () => {
      if (!moves) {
        return
      }

      const timer = setInterval(
        () => setNewest(minuteNow()),
        MINUTE_MS,
      )

      return () => clearInterval(timer)
    },
    [moves],
  )

  return newest
}
