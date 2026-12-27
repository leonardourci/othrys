import { useEffect, useState } from 'react'
import type { Found } from '#setup/found.ts'
import type { Command } from '#web-connection/connection.ts'
import { usePageShown } from '#web-shared/screen.ts'

const LOOK_AGAIN_MS = 4000

export const hasReadyAgent = ({ found }: { found: Found }) =>
  found.agents.some(({ state }) => state === 'ready')

// What this computer has, read again until an agent is ready, so that an install or a sign-in in a terminal shows by itself.
export function useFound({
  command,
  connected,
}: {
  command: Command
  connected: boolean
}): Found | undefined {
  const shown = usePageShown()
  const [
    found,
    setFound,
  ] = useState<Found>()
  const settled = found !== undefined && hasReadyAgent({ found })

  useEffect(
    () => {
      if (!connected || !shown || settled) {
        return
      }

      let timer: ReturnType<typeof setTimeout>
      let left = false

      const look = async () => {
        try {
          const answer = await command({
            name: 'setup',
            args: ['found'],
          })

          if (!left) {
            setFound(answer as unknown as Found)
          }
        } catch (error) {
          console.error(
            'Reading what this computer has failed',
            error,
          )
        }

        if (!left) {
          timer = setTimeout(
            look,
            LOOK_AGAIN_MS,
          )
        }
      }

      void look()

      return () => {
        left = true
        clearTimeout(timer)
      }
    },
    [
      command,
      connected,
      shown,
      settled,
    ],
  )

  return found
}
