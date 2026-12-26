import type { Command } from '#web-connection/connection.ts'
import type { Harness } from '#accounts/dispatch-config.ts'
import { writeAccount } from './account-settings.tsx'
import { useDispatchDocument, useTitanDispatch } from './heads-dispatch.ts'

export interface AccountFields {
  provider: Harness
  label: string
  folder: string
}

export function useAccountWrites({ command }: { command: Command }) {
  const {
    snapshot,
    resource,
  } = useDispatchDocument()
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
    },
  }
}

export type AccountWrites = ReturnType<typeof useAccountWrites>
