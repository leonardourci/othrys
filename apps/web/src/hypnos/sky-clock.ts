import { useEffect, useMemo, useState } from 'react'
import { usePageShown } from '#web-shared/screen.ts'
import { skyTime, type SkyCoordinates } from '#hypnos/sky-time.ts'

const SKY_MINUTE_MS = 60_000
const currentMinute = () => Math.floor(Date.now() / SKY_MINUTE_MS) * SKY_MINUTE_MS

export function useSkyClock({
  active,
  timeZone,
  coordinates,
}: {
  active: boolean
  timeZone: string
  coordinates?: SkyCoordinates
}) {
  const shown = usePageShown()
  const [
    at,
    setAt,
  ] = useState(currentMinute)
  const latitude = coordinates?.latitude
  const longitude = coordinates?.longitude

  useEffect(
    () => {
      if (!active || !shown) {
        return
      }

      const update = () => setAt(currentMinute())
      update()
      const timer = setInterval(
        update,
        SKY_MINUTE_MS,
      )

      return () => clearInterval(timer)
    },
    [
      active,
      shown,
    ],
  )

  return useMemo(
    () => {
      const place = latitude === undefined || longitude === undefined ? undefined : {
        latitude,
        longitude,
      }

      return skyTime({
        at,
        timeZone,
        coordinates: place,
      })
    },
    [
      at,
      timeZone,
      latitude,
      longitude,
    ],
  )
}
