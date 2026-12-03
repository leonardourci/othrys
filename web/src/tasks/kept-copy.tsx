import { useState } from 'react'
import type { Command } from '#web-app/connection.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'

// A copy Othrys kept because its work has not landed: why it stayed, and the owner's way to let it go.
export function KeptCopy({
  task,
  reason,
  connected,
  command,
  notify,
}: {
  task: string
  reason: string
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
  const savedRef = `refs/othrys/discarded/${task}`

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
      <Button variant="surface" disabled={!connected} onClick={() => setConfirming(true)}>Discard work…</Button>
      {confirming && (
        <Dialog title="Discard this task's work?" close={() => setConfirming(false)}>
          <div className="dialog-body flex flex-col gap-3 px-4 pt-2 pb-3.5 text-ui">
            <p>
              Othrys saves the copy's commits and uncommitted changes under
              {' '}
              <code>{savedRef}</code>
              {' '}
              in the project, then removes the copy.
            </p>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setConfirming(false)}>Keep</Button>
              <Button variant="primary" disabled={discarding || !connected} onClick={discard}>Save and discard</Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
