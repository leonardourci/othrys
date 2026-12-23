import { useEffect, useRef, useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import type { Harness } from '#workers/dispatch-config.ts'
import { homeFolderValid } from '#workers/account-choice.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import { Button, Input, Select } from '#web-shared/ui/controls.tsx'
import { PROVIDERS } from '#web-workers/account-model-picker.tsx'
import { accountLabelProblem, FOLDER_EXAMPLES, writeAccount } from '#web-workers/account-settings.tsx'
import { ConfirmRemove } from '#web-workers/dispatch-settings.tsx'
import { DISPATCH_CHANGED, useDispatchDocument, useTitanDispatch } from '#web-workers/heads-dispatch.ts'
import { SignInCommand } from './sign-in.tsx'

interface AccountFields {
  provider: Harness
  label: string
  folder: string
}

const failureText = ({ error }: { error: unknown }) =>
  error instanceof Error ? error.message : String(error)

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

function NameEditor({
  saved,
  save,
  close,
}: {
  saved: string
  save({ label }: { label: string }): Promise<void>
  close(): void
}) {
  const [
    draft,
    setDraft,
  ] = useState(saved)
  const [
    problem,
    setProblem,
  ] = useState<string>()
  const input = useRef<HTMLTextAreaElement>(null)
  const finishedEditing = useRef(false)

  useEffect(
    () => {
      input.current?.focus(); input.current?.select()
    },
    [],
  )

  const commit = async () => {
    const label = draft.trim()

    if (finishedEditing.current) {
      return
    }

    if (label === saved) {
      finishedEditing.current = true
      close()

      return
    }

    const labelProblem = accountLabelProblem({ label })

    if (labelProblem) {
      setProblem(labelProblem)

      return
    }

    finishedEditing.current = true

    try {
      await save({ label })
      close()
    } catch (error) {
      if (!(error instanceof CommandFailure)) {
        throw error
      }

      finishedEditing.current = false
      setProblem(error.message)
    }
  }

  return (
    <form
      noValidate
      className="usage-account-rename flex min-w-0 flex-1 flex-col gap-0.75 [&_.input]:w-full [&_.input]:px-1.5 [&_.input]:py-0.5 [&_.input]:font-mono [&_.input]:font-bold"
      onSubmit={event => {
        event.preventDefault(); void commit()
      }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          void commit()
        }
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation(); finishedEditing.current = true; close()
        }
      }}
    >
      <Input
        ref={input}
        aria-label="Account name"
        value={draft}
        aria-invalid={!!problem || undefined}
        onChange={event => {
          setDraft(event.target.value); setProblem(undefined)
        }}
      />
      {problem && <span className="usage-account-problem text-meta text-red" role="alert">{problem}</span>}
    </form>
  )
}

export function AccountName({
  label,
  editable,
  save,
}: {
  label: string
  editable: boolean
  save({ label }: { label: string }): Promise<void>
}) {
  const [
    editing,
    setEditing,
  ] = useState(false)

  if (editing) {
    return (
      <NameEditor
        saved={label}
        save={save}
        close={() => setEditing(false)}
      />
    )
  }

  return editable ? (
    <Button
      className="usage-account-name min-h-0 min-w-0 cursor-text justify-start truncate p-0 font-mono text-inherit-size font-bold"
      aria-label={`Rename ${label}`}
      onClick={() => setEditing(true)}
    >{label}
    </Button>
  ) : <b className="min-w-0 truncate font-mono">{label}</b>
}

export function AccountRemove({
  label,
  remove,
  notify,
}: {
  label: string
  remove(): Promise<void>
  notify({ text }: { text: string }): void
}) {
  return (
    <ConfirmRemove
      label={`Remove ${label}`}
      question="Remove?"
      icon="trash"
      then=".usage-add-account"
      remove={() => {
        void remove().catch((error: unknown) => notify({ text: failureText({ error }) }))
      }}
    />
  )
}

export function AddAccount({
  command,
  save,
  close,
}: {
  command: Command
  save({ account }: { account: AccountFields }): Promise<void>
  close(): void
}) {
  const [
    account,
    setAccount,
  ] = useState<AccountFields>({
    provider: 'claude',
    label: '',
    folder: '',
  })
  const [
    problem,
    setProblem,
  ] = useState<string>()
  const [
    signIn,
    setSignIn,
  ] = useState<string>()

  const signInRequest = useRef(0)

  const askSignIn = ({
    provider,
    folder,
  }: {
    provider: Harness
    folder: string
  }) => {
    const request = ++signInRequest.current
    setSignIn(undefined)

    if (!homeFolderValid({ folder })) {
      return
    }

    command({
      name: 'account',
      args: [
        'sign-in',
        '--provider',
        provider,
        '--folder',
        folder,
      ],
    }).then(
      receipt => {
        if (request === signInRequest.current) {
          setSignIn((receipt.command as string | null) ?? undefined)
        }
      },
      (error: unknown) => {
        if (request === signInRequest.current) {
          setProblem(failureText({ error }))
        }
      },
    )
  }

  const submit = async () => {
    const label = account.label.trim()
    const folder = account.folder.trim()
    const labelProblem = accountLabelProblem({ label })

    if (labelProblem) {
      setProblem(labelProblem)

      return
    }

    if (!homeFolderValid({ folder })) {
      setProblem('Use an absolute home folder or ~/path.')

      return
    }

    try {
      await save({
        account: {
          ...account,
          label,
          folder,
        },
      })
      close()
    } catch (error) {
      if (!(error instanceof CommandFailure)) {
        throw error
      }

      setProblem(error.message)
    }
  }

  return (
    <form
      noValidate
      className="usage-new-account flex flex-col gap-2 border-t border-subtle py-2.5 [&_.input]:w-full"
      aria-label="New account"
      onSubmit={event => {
        event.preventDefault(); void submit()
      }}
    >
      <span className="flex items-center gap-2 [&_.select]:shrink-0 [&_.select_.button]:whitespace-nowrap">
        <Select
          label="Account provider"
          value={account.provider}
          options={PROVIDERS.filter(item => item.harness !== 'agent').map(item => ({
            value: item.harness,
            label: item.label,
            icon: item.icon,
          }))}
          onChange={({ value }) => {
            setAccount({
              ...account,
              provider: value as Harness,
            })
            askSignIn({
              provider: value as Harness,
              folder: account.folder.trim(),
            })
          }}
        />
        <Input
          autoFocus
          aria-label="Display name"
          placeholder="Display name"
          value={account.label}
          onChange={event => setAccount({
            ...account,
            label: event.target.value,
          })}
        />
      </span>
      <Input
        aria-label="Existing home folder"
        placeholder={FOLDER_EXAMPLES[account.provider]}
        value={account.folder}
        onChange={event => {
          signInRequest.current++
          setSignIn(undefined)
          setAccount({
            ...account,
            folder: event.target.value,
          })
        }}
        onBlur={() => askSignIn({
          provider: account.provider,
          folder: account.folder.trim(),
        })}
      />
      <SignInCommand command={signIn} />
      {problem && <span className="usage-account-problem text-meta text-red" role="alert">{problem}</span>}
      <span className="flex justify-end gap-2">
        <Button onClick={close}>Cancel</Button>
        <Button variant="primary" type="submit">Add</Button>
      </span>
    </form>
  )
}
