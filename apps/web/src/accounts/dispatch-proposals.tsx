import { SettingsBox } from '#web-shared/ui/settings-box.tsx'
import { useState } from 'react'
import type { TitanState } from '#store/model.ts'
import type { DispatchChange } from '#accounts/dispatch-check.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import type { Command } from '#web-connection/connection.ts'
import { useTitanDispatch } from './heads-dispatch.ts'
import { useModelName, type NameModel } from './model-names.ts'

function withModelNames({
  value,
  field,
  nameModel,
}: {
  value: unknown
  field?: string
  nameModel: NameModel
}): unknown {
  if (typeof value === 'string') {
    return field === 'model' ? nameModel({ model: value }) : value
  }

  if (Array.isArray(value)) {
    return value.map((
      item: unknown,
      index,
    ) => withModelNames({
      value: item,
      field: String(index),
      nameModel,
    }))
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([
      key,
      part,
    ]) => [
      key,
      withModelNames({
        value: part,
        field: key,
        nameModel,
      }),
    ]))
  }

  return value
}

function shown({
  path,
  value,
  nameModel,
}: {
  path: string
  value: unknown
  nameModel: NameModel
}): string {
  if (value === undefined) {
    return 'none'
  }

  return JSON.stringify(withModelNames({
    value,
    field: path.split('/').at(-1),
    nameModel,
  }))
}

const COMMAND_PREVIEW_FIELDS = [
  'name',
  'args',
  'cwd',
]

function useDispatchProposals({
  state,
  command,
  notify,
}: {
  state: TitanState
  command: Command
  notify({ text }: { text: string }): void
}) {
  const [
    busy,
    setBusy,
  ] = useState<string>()
  const statuses = useTitanDispatch({ command }).proposals

  const resolve = async ({
    token,
    action,
    name,
  }: {
    name: 'rule' | 'approval'
    token: string
    action: 'confirm' | 'dismiss'
  }) => {
    setBusy(token)

    try {
      await command({
        name,
        args: [
          action,
          token,
          ...(action === 'confirm' ? [
            '--confirm',
            token,
          ] : []),
        ],
      })
    } catch (error) {
      notify({ text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const proposals = (state.dispatchProposals ?? []).map(proposal => ({
    proposal,
    status: statuses.find(item => item.token === proposal.token),
    changes: proposal.kind === 'dispatch' ? JSON.parse(proposal.before) as DispatchChange[] : [],
    name: proposal.kind === 'command' ? 'approval' as const : 'rule' as const,
  }))

  return {
    proposals,
    busy,
    resolve,
  }
}

export function DispatchProposals({
  state,
  command,
  connected,
  notify,
}: {
  state: TitanState
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const {
    proposals,
    busy,
    resolve,
  } = useDispatchProposals({
    state,
    command,
    notify,
  })

  const nameModel = useModelName()

  return proposals.map(({
    proposal,
    status,
    changes,
    name,
  }) => {
    const note = status?.reason
      ? `${status.reason}. Dismiss it and ask Titan again.`
      : 'Titan proposes this change. Confirm to apply it.'
    const applying = proposal.status === 'applying'
    const commandApplying = proposal.kind === 'command' && applying
    const applyingMessage = proposal.kind === 'dispatch'
      ? 'Applying… Dismiss hides this change. The action continues.'
      : 'Applying…'
    const commandPreview = proposal.kind === 'command' ? JSON.stringify(
      JSON.parse(proposal.value),
      COMMAND_PREVIEW_FIELDS,
      2,
    ) : undefined

    return (
      <SettingsBox key={proposal.token} aria-label="Pending settings change">
        <strong>{proposal.summary}</strong>
        <p className="muted">{note}</p>
        {proposal.error && <p role="alert">{proposal.error}</p>}
        {applying && <p role="status">{applyingMessage}</p>}
        {proposal.kind === 'dispatch' ? (
          <ul>
            {changes.map(change => (
              <li key={change.path}>
                <code>{change.path}</code> {shown({
                  path: change.path,
                  value: change.before,
                  nameModel,
                })}
                {' → '}
                {shown({
                  path: change.path,
                  value: change.after,
                  nameModel,
                })}
              </li>
            ))}
          </ul>
        ) : (
          <pre>{commandPreview}</pre>
        )}
        <div className="row">
          {!status?.outOfDate && (
            <Button
              variant="primary"
              disabled={!connected || Boolean(busy) || Boolean(proposal.status)}
              onClick={() => void resolve({
                name,
                token: proposal.token,
                action: 'confirm',
              })}
            >Confirm
            </Button>
          )}
          <Button
            disabled={!connected || Boolean(busy) || commandApplying}
            onClick={() => void resolve({
              name,
              token: proposal.token,
              action: 'dismiss',
            })}
          >Dismiss
          </Button>
        </div>
      </SettingsBox>
    )
  })
}
