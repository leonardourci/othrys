import { useEffect, useState } from 'react'
import { isUsable } from '#setup/agent-action.ts'
import type { Found } from '#setup/found.ts'
import type { Command } from '#web-connection/connection.ts'
import { usePageShown } from '#web-shared/screen.ts'
import { useAgentDiscovery } from './agent-discovery.ts'

const LOOK_AGAIN_MS = 4000

export const hasUsableAgent = ({ found }: { found: Found }) => found.agents.some(isUsable)

export function useFound({
  command,
  connected,
}: {
  command: Command
  connected: boolean
}): {
  found?: Found
} {
  const shown = usePageShown()
  const [
    startedNew,
    setStartedNew,
  ] = useState<boolean>()
  const discovery = useAgentDiscovery({
    command,
    connected,
  })
  const found = discovery.value
  const look = discovery.reload
  const settled = startedNew === false || found !== undefined && hasUsableAgent({ found })

  if (startedNew === undefined && found) {
    setStartedNew(found.isNew)
  }

  useEffect(
    () => {
      if (!connected || !shown || settled || discovery.reloading || !found && !discovery.error) {
        return
      }

      const timer = setTimeout(
        look,
        LOOK_AGAIN_MS,
      )

      return () => {
        clearTimeout(timer)
      }
    },
    [
      connected,
      look,
      settled,
      shown,
      found,
      discovery.reloading,
      discovery.error,
    ],
  )

  return {
    found: startedNew ? found : undefined,
  }
}
