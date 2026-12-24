import { dispatchDocument, useDispatch } from './dispatch-resource.ts'
import { useSyncExternalStore } from 'react'
import type { AgentConfig } from '#workers/model.ts'
import type { EffectiveDispatch } from '#workers/dispatch-config.ts'
import { harnessAccount, hasNativeAccounts } from '#workers/account-choice.ts'
import type { Command } from '#web-app/connection.ts'

// rule apply answers with what changed; reading the document in the same step lets the preview become the saved state without a gap.
export const showingAfter = ({ command }: { command: Command }): Command => Object.assign(
  async ({
    name,
    args,
    onChecking,
  }: Parameters<Command>[0]) => {
    const applied = await command({
      name,
      args,
      onChecking,
    })

    // The change is saved; a failed read only leaves the next refresh to show it.
    return command({
      name: 'rule',
      args: ['show'],
    }).catch(() => applied)
  },
  {
    retain: command.retain,
    titanId: command.titanId,
  },
)

// The account an agent runs on: the one it names, or its harness's first registered account.
export const resolvedAccount = ({
  effective,
  agent,
}: {
  effective?: EffectiveDispatch
  agent: Pick<AgentConfig, 'harness' | 'account'>
}) => agent.account ?? (effective ? harnessAccount({
  effective,
  harness: agent.harness,
}) : undefined)

export function useDispatchDocument() {
  const resource = dispatchDocument()
  const snapshot = useSyncExternalStore(
    resource.subscribe,
    resource.snapshot,
  )

  return {
    snapshot,
    resource,
  }
}

export function useTitanDispatch({ command }: { command: Command }) {
  const dispatch = useDispatch({ titanId: command.titanId })
  const saved = useDispatchDocument().snapshot.view
  const listed = dispatch?.effective
  let effective = listed

  // An account saved in Settings reaches the saved document before this view follows; the newer accounts win.
  if (listed && saved && saved.revision >= dispatch.revision
    && hasNativeAccounts({ accounts: saved.document.accounts })) {
    effective = {
      ...listed,
      accounts: saved.document.accounts,
      fallback: undefined,
    }
  }

  return {
    effective,
    error: dispatch?.error ?? '',
    proposals: dispatch?.proposals ?? [],
    starts: dispatch?.starts,
  }
}
