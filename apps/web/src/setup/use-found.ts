import { useCallback, useEffect, useState } from 'react'
import type { Found } from '#setup/found.ts'
import type { Command } from '#web-connection/connection.ts'
import { usePageShown } from '#web-shared/screen.ts'

const LOOK_AGAIN_MS = 4000

export const hasReadyAgent = ({ found }: { found: Found }) => found.agents.some(({
  installation,
  connection,
  auth,
}) => installation === 'found' && connection === 'connected' && auth !== 'needs-sign-in')

// What this computer has, read again until an agent is ready, so that an install or a sign-in in a terminal shows by itself.
// The server says whether the home is new. In one with projects nothing shows, not even while the page still loads its Titans.
export function useFound({
  command,
  connected,
}: {
  command: Command
  connected: boolean
}): {
  found?: Found
  look(): void
} {
  const shown = usePageShown()
  const [
    startedNew,
    setStartedNew,
  ] = useState<boolean>()
  const [
    found,
    setFound,
  ] = useState<Found>()
  const settled = startedNew === false || found !== undefined && hasReadyAgent({ found })

  const look = useCallback(
    async () => {
      const answer = await command({
        name: 'setup',
        args: ['found'],
      }) as unknown as Found
      setStartedNew(before => before ?? answer.isNew)
      setFound(answer)
    },
    [command],
  )

  useEffect(
    () => {
      if (!connected || !shown || settled) {
        return
      }

      let timer: ReturnType<typeof setTimeout>
      let left = false

      const lookAgain = async () => {
        await look().catch((error: unknown) => console.error(
          'Reading what this computer has failed',
          error,
        ))

        if (!left) {
          timer = setTimeout(
            lookAgain,
            LOOK_AGAIN_MS,
          )
        }
      }

      void lookAgain()

      return () => {
        left = true
        clearTimeout(timer)
      }
    },
    [
      connected,
      look,
      settled,
      shown,
    ],
  )

  return {
    found: startedNew ? found : undefined,
    look: () => void look(),
  }
}
