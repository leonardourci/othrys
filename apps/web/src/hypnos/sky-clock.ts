import { useEffect, useMemo, useState } from 'react'
import { useMotionDuration } from '#web-shared/motion.ts'
import { usePageShown } from '#web-shared/screen.ts'
import { useStableActions } from '#web-shared/stable.ts'
import type { Command } from '#web-connection/connection.ts'
import type { HypnosClock } from '#hypnos/page.ts'
import { skyTime } from '#hypnos/sky-time.ts'

const SKY_MINUTE_MS = 60_000
interface Reading {
  clock: HypnosClock
  received: number
  at: number
}

export function useSkyClock({
  active,
  connected,
  command,
}: {
  active: boolean
  connected: boolean
  command: Command
}) {
  const shown = usePageShown()
  const motion = useMotionDuration()
  const requests = useStableActions({ actions: { command } })
  const [
    reading,
    setReading,
  ] = useState<Reading | null>(null)
  const [
    error,
    setError,
  ] = useState('')
  useEffect(
    () => {
      if (!active) {
        setReading(null)

        return
      }

      if (!shown) {
        return
      }

      let current = true
      let pending = false

      const update = async () => {
        if (pending) {
          return
        }

        pending = true

        try {
          if (!connected) {
            throw new Error('The computer clock is unavailable while disconnected')
          }

          const receipt = await requests.command({
            name: 'hypnos',
            args: ['--clock'],
          })

          if (typeof receipt.now !== 'number' || !Number.isFinite(receipt.now) || typeof receipt.timeZone !== 'string') {
            throw new Error('Othrys did not return its computer clock')
          }

          if (current) {
            const clock = receipt as unknown as HypnosClock
            setReading({
              clock,
              received: performance.now(),
              at: clock.now,
            })
            setError('')
          }
        } catch {
          if (current) {
            setReading(previous => previous ? {
              ...previous,
              at: previous.clock.now + performance.now() - previous.received,
            } : null)

            if (connected) {
              setError('The computer clock could not be read')
            }
          }
        } finally {
          pending = false
        }
      }

      void update()
      const timer = motion === 0 ? undefined : setInterval(
        () => void update(),
        SKY_MINUTE_MS,
      )

      return () => {
        current = false

        if (timer !== undefined) {
          clearInterval(timer)
        }
      }
    },
    [
      active,
      shown,
      motion,
      connected,
      requests,
    ],
  )
  const appearance = useMemo(
    () => reading ? skyTime({
      at: reading.at,
      timeZone: reading.clock.timeZone,
      coordinates: reading.clock.coordinates,
    }) : undefined,
    [reading],
  )

  return {
    appearance,
    timeZone: reading?.clock.timeZone,
    error: active ? error : '',
  }
}
