import { useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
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
      <RichText text={reason} />
      {canDiscard && <Button variant="surface" disabled={!connected || discarding} onClick={() => setConfirming(true)}>Discard work…</Button>}
      {confirming && (
        <Dialog title="Discard this task's work?" close={closeConfirmation}>
          <div className="dialog-body flex flex-col gap-3 px-4 pt-2 pb-3.5 text-ui">
            <p>
              Othrys saves the copy's commits and uncommitted changes, excluding ignored files,
              under a ref in
              {' '}
              <code>refs/othrys/discarded/</code>
              {' '}
              in the project, then removes the copy.
            </p>
            <div className="flex justify-end gap-2">
              <Button disabled={discarding} onClick={closeConfirmation}>Keep</Button>
              <Button variant="primary" disabled={discarding || !connected} onClick={discard}>
                {discarding ? 'Saving and discarding…' : 'Save and discard'}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
