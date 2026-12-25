import { useState, type ReactNode } from 'react'
import type { Command } from '#web-connection/connection.ts'
import type { Harness } from '#workers/dispatch-config.ts'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { SignInCommand } from './sign-in.tsx'
import { AccountAddRow } from './account-add-row.tsx'
import { AccountRow } from './account-row.tsx'
import type { PageAccount } from '#usage/usage.service.ts'
import { AccountStatus } from './account-status.tsx'
import { showsWindows } from './account-windows.tsx'
import { useAccountWrites } from './account-writes.ts'
import { QuotaToolLine } from './quota-tool-line.tsx'
import { DraggableChip } from './chip-drag.tsx'
import { useAccountReadings } from './use-account-readings.ts'

export interface AccountsSectionProps {
  command: Command
  error?: string
  notify({ text }: { text: string }): void
  addProvider?: Harness
  sectionClass?: string
  accountDetails?({ account }: { account: PageAccount }): ReactNode
}

export function AccountsSection({
  command,
  error: failure,
  notify,
  addProvider,
  sectionClass = '',
  accountDetails,
}: AccountsSectionProps) {
  const readings = useAccountReadings()
  const writes = useAccountWrites({ command })
  const [
    newId,
    setNewId,
  ] = useState(() => addProvider === undefined ? undefined : crypto.randomUUID())
  const error = failure || readings?.error
  const accounts = readings?.error ? undefined : readings?.list
  const empty = accounts?.length === 0
  const adding = newId !== undefined
  const hasStatus = ({ account }: { account: PageAccount }) =>
    !accountDetails || account.state !== 'usable' || !showsWindows({ account })
  const arrived = adding && accounts?.some(account => account.name.endsWith(`:${newId}`))

  if (arrived) {
    setNewId(undefined)
  }

  return (
    <section className={`flex flex-col ${sectionClass}`} aria-label="Accounts">
      <span className="flex items-center justify-between">
        <h3 className="eyebrow">Accounts</h3>
        {!adding && (
          <IconButton
            className="add-account"
            size="small"
            icon="plus"
            iconSize={ICON_SIZE.inline}
            label="Add account"
            disabled={!writes.ready}
            onClick={() => setNewId(crypto.randomUUID())}
          />
        )}
      </span>
      {error && <p className="text-ui text-red" role="alert">{error}</p>}
      {!accounts && !error && <p className="text-ui text-muted">Reading accounts…</p>}
      {empty && !adding && <p className="text-ui text-muted">No accounts yet. Add one with +.</p>}
      {accounts && !empty && (
        <ul className="flex flex-col">
          {accounts.map(account => (
            <AccountRow
              key={account.name}
              name={account.name}
              fields={{
                provider: account.provider,
                label: account.label,
                folder: account.folder,
              }}
              writes={writes}
              status={hasStatus({ account }) && <AccountStatus account={account} />}
              notify={notify}
              nameChip={({ chip }) => (
                <DraggableChip
                  id={`account:${account.name}`}
                  disabled={account.provider === 'agent'}
                  source={{
                    kind: 'account',
                    name: account.name,
                  }}
                >{chip}
                </DraggableChip>
              )}
            >
              {accountDetails?.({ account })}
              {account.state === 'signed-out' && <SignInCommand command={account.signIn} />}
            </AccountRow>
          ))}
        </ul>
      )}
      <QuotaToolLine command={command} />
      {adding && (
        <AccountAddRow
          key={newId}
          command={command}
          initialProvider={addProvider}
          save={({ account }) => writes.save({
            key: `${account.provider}:${newId}`,
            account,
          })}
          close={() => setNewId(current => current === newId ? undefined : current)}
        />
      )}
    </section>
  )
}
