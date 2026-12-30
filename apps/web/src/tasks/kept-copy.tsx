import { useState } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { ConfirmDialog } from '#web-shared/ui/confirm-dialog.tsx'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'

export function KeptCopy({
  task,
  reason,
  canDiscard,
  connected,
  command,
  notify,
}: {
  task: string
  reason: string
  canDiscard: boolean
  connected: boolean
  command: Command
  notify({ text }: { text: string }): void
}) {
  const [
    confirming,
    setConfirming,
  ] = useState(false)
  const [
    discarding,
    setDiscarding,
  ] = useState(false)

  const closeConfirmation = () => {
    if (!discarding) {
      setConfirming(false)
    }
  }

  const discard = async () => {
    setDiscarding(true)

    try {
      await command({
        name: 'task',
        args: [
          'copy',
          task,
          'remove',
          '--discard',
        ],
      })
      setConfirming(false)
    } catch (error) {
      notify({ text: (error as Error).message })
    } finally {
      setDiscarding(false)
    }
  }

  return (
    <div className="copy-warning flex flex-col items-start gap-1.5 text-meta text-gold">
      <RichText text={`The copy is kept: ${reason}`} />
      {canDiscard && <Button variant="surface" disabled={!connected || discarding} onClick={() => setConfirming(true)}>Discard work…</Button>}
      {confirming && (
        <ConfirmDialog
          title="Discard this task's work?"
          cancel="Keep"
          confirm={discarding ? 'Saving and discarding…' : 'Save and discard'}
          closeOnConfirm={false}
          busy={discarding}
          confirmDisabled={!connected}
          onConfirm={() => void discard()}
          close={closeConfirmation}
        >
          <p>
            Othrys saves the copy's commits and uncommitted changes under a ref in
            {' '}
            <code>refs/othrys/discarded/</code>
            {' '}
            in the project, moves the files Git ignores to the task's folder, then removes the copy.
          </p>
        </ConfirmDialog>
      )}
    </div>
  )
}

export function SavedWork({ note }: { note: string }) {
  const command = /`(git [^`]+)`/.exec(note)?.[1]

  return (
    <div className="flex items-start gap-2 text-meta text-muted">
      <div className="min-w-0 flex-1">
        <RichText text={note} />
      </div>
      {command && <CopyButton label="Copy command" text={() => command} />}
    </div>
  )
}
