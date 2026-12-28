import type { Found } from '#setup/found.ts'
import type { DiscoveredAgent } from '#agents/discovery.ts'
import type { Command } from '#web-connection/connection.ts'
import { receiveValue, useCachedList } from '#web-shared/cached-list.ts'
import { useStableActions } from '#web-shared/stable.ts'
import { useEffect, useRef } from 'react'
import { usePageTitans, useSharedSettings } from '#web-settings/shared-settings.ts'
import { useAccountReadings } from '#web-accounts/use-account-readings.ts'
import { useDispatchDocument } from '#web-accounts/heads-dispatch.ts'

const FOUND = 'agents-found'

export const agentRowKey = ({ agent }: { agent: DiscoveredAgent }): string =>
  agent.transport === 'acp' ? agent.id : agent.account ?? agent.id

export const receiveFound = ({ found }: { found: Found }) => receiveValue({
  key: FOUND,
  value: found,
})

export function useAgentDiscovery({
  command,
  connected,
  open = true,
}: {
  command: Command
  connected: boolean
  open?: boolean
}) {
  const list = useCachedList<Found>({
    key: FOUND,
    connected,
    open,
    fetch: async () => await command({
      name: 'setup',
      args: ['found'],
    }) as unknown as Found,
  })
  const actions = useStableActions({ actions: { reload: list.reload } })
  const configured = useDispatchDocument().snapshot.view?.document.accounts
  const settings = useSharedSettings()
  const titans = usePageTitans()
  const accounts = useAccountReadings()
  const identity = JSON.stringify({
    configured,
    agents: settings?.agents,
    titans,
    accounts: accounts?.list.map(({
      name,
      label,
      provider,
      folder,
      state,
    }) => ({
      name,
      label,
      provider,
      folder,
      state,
    })),
  })
  const previous = useRef(identity)

  useEffect(
    () => {
      if (!connected || !list.value || list.reloading || previous.current === identity) {
        return
      }

      previous.current = identity
      actions.reload()
    },
    [
      connected,
      identity,
      list.value,
      list.reloading,
      actions,
    ],
  )

  return {
    ...list,
    ...actions,
  }
}
