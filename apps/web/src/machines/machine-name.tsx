import { useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { Button, Input } from '#web-shared/ui/controls.tsx'
import { failureText, handleEditKey } from '#web-accounts/account-row.tsx'

export function MachineName({
  command,
  address,
  name,
  renamed,
}: {
  command: Command
  address: string
  name: string
  renamed(): Promise<void>
}) {
  const [
    text,
    setText,
  ] = useState<string>()
  const [
    saving,
    setSaving,
  ] = useState<string>()
  const [
    problem,
    setProblem,
  ] = useState<string>()

  const save = () => {
    const next = text?.trim()
    setText(undefined)

    if (next === undefined || next === name) {
      return
    }

    setSaving(next || name)
    setProblem(undefined)
    void command({
      name: 'machine',
      args: [
        '--address',
        address,
        `--name=${next}`,
      ],
    }).then(renamed)
      .catch((error: unknown) => setProblem(failureText({ error })))
      .finally(() => setSaving(undefined))
  }

  return (
    <div className="machine-name min-w-0">
      {text === undefined ? (
        <Button
          className="-mx-1.5 -my-0.5 min-h-0 max-w-full cursor-text px-1.5 py-0.5 font-bold"
          aria-label={`Rename ${name}`}
          onClick={() => setText(name)}
        ><span className="truncate">{saving ?? name}</span>
        </Button>
      ) : (
        <Input
          autoFocus
          className="w-55 max-w-full px-1.5 py-0.5 font-bold"
          aria-label="Machine name"
          value={text}
          onFocus={event => event.currentTarget.select()}
          onChange={event => setText(event.target.value)}
          onBlur={save}
          onKeyDown={event => handleEditKey({
            event,
            save,
            cancel: () => setText(undefined),
          })}
        />
      )}
      {problem && <p className="text-meta text-red" role="alert">{problem}</p>}
    </div>
  )
}
