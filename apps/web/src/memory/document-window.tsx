import type { Command } from '#web-connection/connection.ts'
import { MemoryDialog } from './memory-dialog.tsx'
import { closeDocument, openDocument, useOpenedDocument } from './open-document.ts'

// The document a chat links to, over whatever page is shown.
export function DocumentWindow({
  commandFor,
  connected,
  notify,
}: {
  commandFor({ id }: { id: string }): Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const opened = useOpenedDocument()

  if (!opened) {
    return null
  }

  const {
    titanId,
    file,
    name,
  } = opened

  return (
    <MemoryDialog
      key={file}
      memory={{
        file,
        name,
        icon: 'file',
      }}
      command={commandFor({ id: titanId })}
      connected={connected}
      notify={notify}
      openDocument={({ file: next }) => openDocument({
        titanId,
        file: next,
        name: next.slice(next.lastIndexOf('/') + 1),
      })}
      close={closeDocument}
    />
  )
}
