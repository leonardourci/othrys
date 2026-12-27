import { useRef, useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import type { Harness } from '#accounts/dispatch-config.ts'
import { homeFolderValid } from '#accounts/account-choice.ts'
import { CommandFailure } from '#web-shared/pending-intents.ts'
import { useTouch } from '#web-shared/screen.ts'
import { Select } from '#web-shared/ui/controls.tsx'
import { PROVIDERS } from './account-model-picker.tsx'
import { SignInCommand } from './sign-in.tsx'
import type { AccountFields } from './account-writes.ts'
import { AccountFieldsInputs, failureText, fieldsProblem, handleEditKey } from './account-row.tsx'
import { TouchKeys } from './touch-keys.tsx'

const PROVIDER_OPTIONS = PROVIDERS.filter(item => item.harness !== 'agent').map(item => ({
  value: item.harness,
  label: item.label,
  icon: item.icon,
}))

export function AccountAddRow({
  command,
  initialProvider = 'claude',
  initialFields,
  initialProblem,
  save,
  close,
}: {
  command: Command
  initialProvider?: Harness
  initialFields?: AccountFields
  initialProblem?: string
  save({ account }: { account: AccountFields }): Promise<void>
  close(): void
}) {
  const [
    fields,
    setFields,
  ] = useState<AccountFields>(initialFields ?? {
    provider: initialProvider,
    label: '',
    folder: '',
  })
  const [
    problem,
    setProblem,
  ] = useState(initialProblem)
  const [
    signIn,
    setSignIn,
  ] = useState<string>()
  const signInRequest = useRef(0)
  const saving = useRef(false)
  const touch = useTouch()

  const askSignIn = ({ next }: { next: AccountFields }) => {
    const request = ++signInRequest.current
    setSignIn(undefined)

    if (!homeFolderValid({ folder: next.folder.trim() })) {
      return
    }

    command({
      name: 'account',
      args: [
        'sign-in',
        '--provider',
        next.provider,
        '--folder',
        next.folder.trim(),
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

  const commit = () => {
    if (saving.current) {
      return
    }

    const next = {
      ...fields,
      label: fields.label.trim(),
      folder: fields.folder.trim(),
    }
    const found = fieldsProblem({ fields: next })

    if (found) {
      setProblem(found)

      return
    }

    saving.current = true
    void save({ account: next }).then(
      close,
      (error: unknown) => {
        saving.current = false

        if (!(error instanceof CommandFailure)) {
          throw error
        }

        setProblem(error.message)
      },
    )
  }

  return (
    <div
      className="account-add-row flex flex-col gap-1 border-t border-subtle py-2.5"
      aria-label="New account"
      role="group"
      onKeyDown={event => handleEditKey({
        event,
        save: commit,
        cancel: close,
      })}
    >
      <span className="flex min-w-0 items-center gap-1.5 max-phone:flex-wrap [&_.select]:shrink-0">
        <Select
          label="Account provider"
          value={fields.provider}
          options={PROVIDER_OPTIONS}
          onChange={({ value }) => {
            const next = {
              ...fields,
              provider: value as Harness,
            }
            setFields(next)
            askSignIn({ next })
          }}
        />
        <AccountFieldsInputs
          autoFocus
          fields={fields}
          change={({ fields: next }) => {
            setFields(next); setProblem(undefined)

            if (next.folder !== fields.folder) {
              askSignIn({ next })
            }
          }}
        />
        {touch && <TouchKeys save={commit} cancel={close} />}
      </span>
      <SignInCommand command={signIn} />
      {problem && <span className="account-problem text-meta text-red" role="alert">{problem}</span>}
    </div>
  )
}
