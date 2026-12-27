import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { homeFolderValid } from '#accounts/account-choice.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import { useTouch } from '#web-shared/screen.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button, Input } from '#web-shared/ui/controls.tsx'
import { Chip } from '#web-shared/ui/chip.tsx'
import { providerFor } from './account-model-picker.tsx'
import { accountLabelProblem, FOLDER_EXAMPLES } from './account-settings.tsx'
import { ConfirmRemove } from './confirm-remove.tsx'
import type { AccountFields, AccountWrites } from './account-writes.ts'
import { TouchKeys } from './touch-keys.tsx'

const FOLDER_PROBLEM = 'Use an absolute home folder or ~/path.'

export const fieldsProblem = ({ fields }: { fields: AccountFields }) => {
  const folderProblem = homeFolderValid({ folder: fields.folder }) ? undefined : FOLDER_PROBLEM

  return accountLabelProblem({ label: fields.label }) ?? folderProblem
}

export const failureText = ({ error }: { error: unknown }) =>
  error instanceof Error ? error.message : String(error)

export const handleEditKey = ({
  event,
  save,
  cancel,
}: {
  event: KeyboardEvent
  save(): void
  cancel(): void
}) => {
  if (event.key === 'Enter') {
    event.preventDefault(); save()
  }

  if (event.key === 'Escape') {
    event.preventDefault(); event.stopPropagation(); cancel()
  }
}

export function AccountFieldsInputs({
  fields,
  change,
  autoFocus = false,
}: {
  fields: AccountFields
  change({ fields }: { fields: AccountFields }): void
  autoFocus?: boolean
}) {
  return (
    <>
      <Input
        autoFocus={autoFocus}
        className="account-name-input w-40 min-w-0 font-mono font-bold max-phone:w-auto max-phone:flex-1"
        aria-label="Account name"
        placeholder="Name"
        value={fields.label}
        onChange={event => change({
          fields: {
            ...fields,
            label: event.target.value,
          },
        })}
      />
      <Input
        className="account-folder-input min-w-0 flex-1 font-mono text-meta"
        aria-label="Home folder"
        placeholder={FOLDER_EXAMPLES[fields.provider]}
        value={fields.folder}
        onChange={event => change({
          fields: {
            ...fields,
            folder: event.target.value,
          },
        })}
      />
    </>
  )
}

function Editor({
  saved,
  save,
  close,
}: {
  saved: AccountFields
  save({ fields }: { fields: AccountFields }): Promise<void>
  close(): void
}) {
  const [opened] = useState(saved)
  const [
    fields,
    setFields,
  ] = useState(saved)
  const [
    problem,
    setProblem,
  ] = useState<string>()
  const touch = useTouch()

  const commit = () => {
    const next = {
      ...saved,
      ...fields.label === opened.label ? {} : { label: fields.label.trim() },
      ...fields.folder === opened.folder ? {} : { folder: fields.folder.trim() },
    }
    const found = fieldsProblem({ fields: next })

    if (found) {
      setProblem(found)

      return
    }

    void save({ fields: next }).then(
      close,
      (error: unknown) => {
        if (!(error instanceof CommandFailure)) {
          throw error
        }

        setProblem(error.message)
      },
    )
  }

  return (
    <span
      className="account-editor flex min-w-0 flex-1 flex-col gap-1"
      onKeyDown={event => handleEditKey({
        event,
        save: commit,
        cancel: close,
      })}
    >
      <span className="flex min-w-0 items-center gap-1.5 max-phone:flex-wrap">
        <AccountFieldsInputs
          autoFocus
          fields={fields}
          change={({ fields: next }) => {
            setFields(next); setProblem(undefined)
          }}
        />
        {touch && <TouchKeys save={commit} cancel={close} />}
      </span>
      {problem && <span className="account-problem text-meta text-red" role="alert">{problem}</span>}
    </span>
  )
}

export function AccountRow({
  name,
  fields,
  displayFolder,
  writes,
  status,
  nameChip,
  notify,
  children,
  detail,
  icon,
}: {
  name: string
  fields: AccountFields
  displayFolder?: string
  writes: AccountWrites
  status?: ReactNode
  nameChip?({ chip }: { chip: ReactNode }): ReactNode
  notify({ text }: { text: string }): void
  children?: ReactNode
  detail?: string
  icon?: string
}) {
  const [
    editing,
    setEditing,
  ] = useState(false)
  const configured = fields.provider === 'agent'
  const editable = writes.ready && !configured
  const provider = providerFor({ harness: fields.provider })
  const nameLabel = <Chip>{fields.label}</Chip>
  const chip = nameChip ? nameChip({ chip: nameLabel }) : nameLabel
  const main = configured ? (
    <span className="account-main flex min-w-0 flex-1 items-center gap-2 max-phone:flex-col max-phone:items-start max-phone:gap-1">
      {chip}
      <span className="truncate text-meta text-muted">{detail ?? 'Configured in settings.json'}</span>
    </span>
  ) : (
    <Button
      className="account-main min-h-0 min-w-0 flex-1 cursor-text justify-start gap-2 p-0 text-left normal-case max-phone:flex-col max-phone:items-start max-phone:gap-1"
      aria-label={`Edit ${fields.label}`}
      disabled={!editable}
      onClick={() => setEditing(true)}
    >
      {chip}
      <span className="max-w-full min-w-0 flex-1 basis-0 truncate font-mono text-meta text-muted max-phone:flex-none">{displayFolder ?? fields.folder}</span>
    </Button>
  )

  return (
    <li className="account-row flex flex-col gap-1.5 border-t border-subtle py-2.5 first:border-t-0" data-account={name}>
      <span className="flex min-w-0 items-center gap-2 max-phone:flex-wrap max-phone:gap-y-1">
        <Icon name={icon ?? provider.icon} size={ICON_SIZE.inline} />
        {editing ? (
          <Editor
            saved={fields}
            close={() => setEditing(false)}
            save={({ fields: next }) => writes.save({
              key: name,
              account: next,
            })}
          />
        ) : main}
        {!editing && status && <span className="account-row-status shrink-0 max-phone:order-last max-phone:basis-full max-phone:pl-5.5">{status}</span>}
        {editable && !editing && (
          <span className="account-remove">
            <ConfirmRemove
              label={`Remove ${fields.label}`}
              question="Remove?"
              icon="trash"
              then=".add-account"
              remove={() => {
                const removing = writes.remove({ key: name })
                void removing.catch((error: unknown) => notify({ text: failureText({ error }) }))
              }}
            />
          </span>
        )}
      </span>
      {children}
    </li>
  )
}
