import { useEffect } from 'react'
import { ComposerSettings } from '#web-chat/composer-ui.tsx'
import { useSessionView, sessionViewKey } from '#web-app/session-view.ts'
import type { Card } from '#tasks/model.ts'
import type { AgentConfig } from '#workers/model.ts'
import { DEFAULT_HARNESS } from '#agents/providers.ts'
import { nextWorker } from '#titan/agent-to-run.ts'
import type { Command } from '#web-connection/connection.ts'
import { Select } from '#web-shared/ui/controls.tsx'
import { AgentPickers } from './agent-pickers.tsx'
import { useTitanDispatch } from '#web-accounts/heads-dispatch.ts'

const PICK_FIELDS = [
  'harness',
  'account',
  'model',
  'effort',
] as const

export interface RepositoryOption {
  value: string
  label: string
}

export function RepositoryPicker({
  value,
  repositories,
  change,
  disabled = false,
}: {
  value: string
  repositories: RepositoryOption[]
  change({ value }: { value: string }): void
  disabled?: boolean
}) {
  return (
    <Select
      label="Repository"
      value={value}
      options={repositories}
      onChange={change}
      disabled={disabled || !repositories.length}
    />
  )
}

export function useCardAgent({
  identity,
  card,
  command,
  connected,
  initial,
}: {
  identity: string
  card?: Card
  initial?: AgentConfig
  command: Command
  connected: boolean
}) {
  const { effective } = useTitanDispatch({ command })
  const [
    chosen,
    choose,
  ] = useSessionView<AgentConfig | undefined>({
    key: sessionViewKey({
      scope: 'worker',
      id: identity,
      field: 'agentSelection',
    }),
    initial,
  })
  const present = card && effective && nextWorker({
    card,
    effective,
  })?.agent
  const pickArrived = chosen !== undefined && present !== undefined && PICK_FIELDS.every(field =>
    chosen[field] === undefined || chosen[field] === present[field])
  // From here on the worker itself says what runs, also after someone else moves it.
  useEffect(
    () => {
      if (pickArrived) {
        choose(undefined)
      }
    },
    [
      choose,
      pickArrived,
    ],
  )
  const fallback = effective?.dispatch.default?.[0] ?? { harness: DEFAULT_HARNESS }
  const agent = chosen ?? present ?? fallback
  const outside = !!card?.agent && card.agent.host !== 'othrys'
  const settings = (
    <ComposerSettings>
      <AgentPickers
        agent={agent}
        command={command}
        connected={connected}
        disabled={outside}
        label="Worker agent"
        selectionLabel="Worker model"
        defaultAction="none"
        fields={['effort']}
        foldable
        onChange={({ next }) => choose(next)}
      />
    </ComposerSettings>
  )

  return {
    agent,
    settings,
    outside,
  }
}
