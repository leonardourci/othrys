import type { Command } from '#web-app/connection.ts'
import type { Harness } from '#workers/dispatch-config.ts'
import { writeAccount } from '#web-workers/account-settings.tsx'
import { DISPATCH_CHANGED, useDispatchDocument, useTitanDispatch } from '#web-workers/heads-dispatch.ts'

export interface AccountFields {
  provider: Harness
  label: string
  folder: string
}

export function useAccountWrites({ command }: { command: Command }) {
  const {
    snapshot,
    resource,
  } = useDispatchDocument({ command })
  const { effective } = useTitanDispatch({ command })
  const revision = snapshot.view?.revision

  return {
    ready: revision !== undefined,
    save: async ({
      key,
      account,
    }: {
      key: string
      account: AccountFields
    }) => {
      if (revision === undefined) {
        return
      }

      await writeAccount({
        command,
        resource,
        revision,
        effective,
        key,
        account,
      })
    },
    remove: async ({ key }: { key: string }) => {
      await command({
        name: 'account',
        args: [
          'remove',
          key,
        ],
      })
      window.dispatchEvent(new Event(DISPATCH_CHANGED))
    },
  }
}

export type AccountWrites = ReturnType<typeof useAccountWrites>
