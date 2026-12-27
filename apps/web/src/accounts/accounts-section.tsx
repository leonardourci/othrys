import { useState, type ReactNode } from 'react'
import type { Command } from '#web-connection/connection.ts'
import type { Account, Harness } from '#accounts/dispatch-config.ts'
import { accountLabel } from '#accounts/account-choice.ts'
import type { DiscoveredAgent } from '#agents/discovery.ts'
import { ICON_SIZE } from '#web-shared/icons.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { SignInCommand } from './sign-in.tsx'
import { AccountAddRow } from './account-add-row.tsx'
import { AccountRow, failureText } from './account-row.tsx'
import type { PageAccount } from '#accounts/usage.service.ts'
import { AccountStatus } from './account-status.tsx'
import { showsWindows } from './account-windows.tsx'
import { useAccountWrites, type AccountFields, type AccountWrites } from './account-writes.ts'
import { QuotaToolLine } from './quota-tool-line.tsx'
import { DraggableChip } from './chip-drag.tsx'
import { useAccountReadings } from './use-account-readings.ts'
import { AgentActions, AgentList, AgentStatus } from '#web-setup/agent-line.tsx'
import { AgentLimitations } from '#web-agents/agent-limitations.tsx'
import { agentRowKey, useAgentDiscovery } from '#web-setup/agent-discovery.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import { useStableActions } from '#web-shared/stable.ts'
import { Disclosure } from '#web-shared/ui/disclosure-control.tsx'
import { useDispatchDocument, useTitanDispatch } from './heads-dispatch.ts'

interface AccountDraft {
  id: string
  open: boolean
  fields?: AccountFields
  problem?: string
}

export interface AccountsSectionProps {
  command: Command
  connected: boolean
  error?: string
  notify({ text }: { text: string }): void
  addProvider?: Harness
  sectionClass?: string
  accountDetails?({ account }: { account: PageAccount }): ReactNode
}

function DiscoveredAccount({
  name,
  agent,
  account,
  usage,
  computer,
  command,
  writes,
  notify,
  accountDetails,
}: {
  name: string
  agent?: DiscoveredAgent
  account?: Account
  usage?: PageAccount
  computer: string
  command: Command
  writes: AccountWrites
  notify({ text }: { text: string }): void
  accountDetails?: AccountsSectionProps['accountDetails']
}) {
  const reading = account && usage?.configuredFolder === account.folder ? usage : undefined
  const fields = account ? {
    provider: account.provider,
    label: accountLabel({
      name,
      account,
    }),
    folder: account.folder,
  } : {
    provider: 'agent' as const,
    label: agent!.label,
    folder: '',
  }
  const authStatus = agent && (!reading || [
    'not read',
    'unknown',
  ].includes(reading.state))
  const detailsShowUsage = reading && accountDetails && reading.state === 'usable' && showsWindows({ account: reading })
  const showUsage = reading && !detailsShowUsage
  let status: ReactNode

  if (authStatus) {
    status = <AgentStatus agent={agent} />
  } else if (showUsage) {
    status = <AccountStatus account={reading} />
  }

  let detail: string | undefined

  if (!account) {
    detail = ''
  } else if (agent?.transport === 'acp') {
    detail = 'Connected'
  }

  return (
    <AccountRow
      name={name}
      fields={fields}
      displayFolder={reading?.folder}
      writes={writes}
      detail={detail}
      icon={agent?.icon}
      status={status}
      notify={notify}
      nameChip={account ? ({ chip }) => (
        <DraggableChip
          id={`account:${name}`}
          disabled={account.provider === 'agent' && agent?.transport !== 'acp'}
          source={{
            kind: 'account',
            name,
          }}
        >{chip}
        </DraggableChip>
      ) : undefined}
    >
      {agent && <AgentActions agent={agent} computer={computer} command={command} />}
      <AgentLimitations agent={agent} />
      {reading && accountDetails?.({ account: reading })}
      {reading?.state === 'signed-out' && !agent?.actions.length && <SignInCommand command={reading.signIn} />}
    </AccountRow>
  )
}

export function AccountsSection({
  command,
  connected,
  error: failure,
  notify,
  addProvider,
  sectionClass = '',
  accountDetails,
}: AccountsSectionProps) {
  const readings = useAccountReadings()
  const configured = useDispatchDocument().snapshot.view?.document.accounts
  const { effective } = useTitanDispatch({ command })
  const discovery = useAgentDiscovery({
    command,
    connected,
  })
  const writes = useAccountWrites({ command })
  const [
    draft,
    setDraft,
  ] = useState<AccountDraft | undefined>(() => addProvider === undefined ? undefined : {
    id: crypto.randomUUID(),
    open: true,
  })
  const { refuseDraft } = useStableActions({
    actions: {
      refuseDraft: ({
        id,
        fields,
        cause,
      }: {
        id: string
        fields: AccountFields
        cause: CommandFailure
      }) => {
        const text = `Could not add ${fields.label}: ${failureText({ error: cause })}`

        if (draft?.id === id) {
          setDraft({
            ...draft,
            open: true,
            fields,
            problem: text,
          })
        } else {
          notify({ text })
        }
      },
    },
  })
  const error = failure || readings?.error || discovery.error
  const registered = effective?.accounts ?? configured
  const accounts = registered ?? Object.fromEntries((readings?.list ?? []).map(account => [
    account.name,
    {
      provider: account.provider,
      folder: account.configuredFolder ?? account.folder,
      label: account.label,
    },
  ]))
  const agents = discovery.value?.agents ?? []
  const missing = agents.filter(agent => agent.installation === 'missing' && (!agent.account || !accounts[agent.account]))
  const present = agents.filter(agent => !missing.includes(agent)
    && (!agent.account || agent.connection === 'available' || accounts[agent.account]))
  const foundAccounts = discovery.value?.dispatchDocument?.document.accounts
  const rows = present.map(agent => {
    const account = agent.account ? accounts[agent.account] : undefined
    const foundAccount = agent.account ? foundAccounts?.[agent.account] : undefined
    const explicitlyConfigured = agent.account !== undefined
      && configured?.[agent.account] !== undefined
    const sameFolder = !account || !explicitlyConfigured || foundAccount?.folder === account.folder

    return {
      key: agentRowKey({ agent }),
      name: agent.account ?? agent.id,
      agent: sameFolder ? agent : {
        ...agent,
        auth: 'unknown' as const,
        actions: [],
      },
      account,
    }
  })
  const others = Object.entries(accounts).filter(([name]) => !present.some(agent =>
    agent.account === name))
  const listed: {
    key: string
    name: string
    agent?: DiscoveredAgent
    account?: Account
  }[] = [
    ...rows,
    ...others.map(([
      name,
      account,
    ]) => ({
      key: name,
      name,
      account,
    })),
  ]
  const empty = !listed.length && discovery.value !== undefined
  const adding = draft?.open === true
  const arrived = adding && Object.keys(accounts).some(name => name.endsWith(`:${draft.id}`))

  if (arrived) {
    setDraft(current => current && {
      ...current,
      open: false,
    })
  }

  return (
    <section className={`flex flex-col ${sectionClass}`} aria-label="Accounts">
      <span className="flex items-center justify-between">
        <h3 className="eyebrow">Accounts</h3>
        <IconButton
          className="add-account"
          size="small"
          icon="plus"
          iconSize={ICON_SIZE.inline}
          label="Add account"
          disabled={adding || !writes.ready}
          onClick={() => setDraft({
            id: crypto.randomUUID(),
            open: true,
          })}
        />
      </span>
      {error && <p className="text-ui text-red" role="alert">{error}</p>}
      {!discovery.value && !error && <p className="text-ui text-muted">Finding accounts and agents…</p>}
      {empty && !adding && <p className="text-ui text-muted">No accounts yet. Add one with +.</p>}
      {(rows.length > 0 || others.length > 0) && (
        <ul className="flex flex-col">
          {listed.map(({
            key,
            name,
            agent,
            account,
          }) => (
            <DiscoveredAccount
              key={key}
              name={name}
              agent={agent}
              account={account}
              usage={readings?.list.find(reading => reading.name === name)}
              computer={discovery.value?.computer ?? ''}
              command={command}
              writes={writes}
              notify={notify}
              accountDetails={accountDetails}
            />
          ))}
        </ul>
      )}
      {missing.length > 0 && <Disclosure title="More agents" className="text-ui text-muted"><AgentList agents={missing} computer={discovery.value!.computer} command={command} /></Disclosure>}
      <QuotaToolLine command={command} />
      {adding && draft && (
        <AccountAddRow
          key={draft.id}
          command={command}
          initialProvider={addProvider}
          initialFields={draft.fields}
          initialProblem={draft.problem}
          save={async ({ account }) => {
            try {
              await writes.save({
                key: `${account.provider}:${draft.id}`,
                account,
              })
            } catch (cause) {
              if (cause instanceof CommandFailure && cause.outcome === 'refused') {
                refuseDraft({
                  id: draft.id,
                  fields: account,
                  cause,
                })
              }

              throw cause
            }
          }}
          close={() => setDraft(current => current?.id === draft.id ? undefined : current)}
        />
      )}
    </section>
  )
}
