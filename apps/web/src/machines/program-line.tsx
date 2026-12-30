import { useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { ConfirmDialog } from '#web-shared/ui/confirm-dialog.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { useProgram } from './use-program.ts'

export function ProgramLine({
  command,
  version,
  removed,
}: {
  command: Command
  version: string
  removed(): Promise<void>
}) {
  const [
    asking,
    setAsking,
  ] = useState(false)
  const {
    running,
    problem,
    run,
  } = useProgram({
    command,
    changed: removed,
  })

  return (
    <div className="program-line mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-2 text-meta text-muted">
      <span>othrys-vitals {version}</span>
      <Button
        className="text-meta"
        disabled={running !== undefined}
        onClick={() => setAsking(true)}
      >{running ? 'Removing…' : 'Remove'}
      </Button>
      {problem && <p className="basis-full text-red" role="alert">{problem}</p>}
      {asking && (
        <ConfirmDialog
          title="Remove othrys-vitals?"
          confirm="Remove"
          onConfirm={() => void run({ step: 'uninstall' })}
          close={() => setAsking(false)}
        >
          <p>
            Othrys then no longer sees how this machine is doing.
            {' '}Its history and its name stay on it.
          </p>
        </ConfirmDialog>
      )}
    </div>
  )
}
