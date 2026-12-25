import { useMemo, useRef, useState } from 'react'
import type { MemoryFile } from '#memory/files.ts'
import type { Command } from '#web-connection/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button, Textarea } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { Segmented } from '#web-shared/ui/segmented.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { DocumentPlaceContext, isInDocuments } from '#web-chat/document-place.ts'
import { DocumentPage } from './document-page.tsx'
import { useMemoryText } from './use-memory-text.ts'
import { usePaste } from './use-paste.ts'

const RAW = {
  value: 'raw',
  label: 'Raw',
  icon: 'code',
}
const VIEWS = [
  {
    value: 'markdown',
    label: 'Markdown',
    icon: 'show',
  },
  RAW,
]
const PAGE_VIEWS = [
  {
    value: 'page',
    label: 'Page',
    icon: 'show',
  },
  RAW,
]

const withoutHeader = ({ text }: { text: string }) => text.replace(
  /^---\n[\s\S]*?\n---\n/,
  '',
)

export interface OpenMemory {
  file: string
  name: string
  icon: string
}

const isPage = ({ file }: { file: string }) => file.endsWith('.html')

export function MemoryDialog({
  memory,
  entry,
  command,
  connected,
  notify,
  openDocument,
  close,
}: {
  memory: OpenMemory
  entry?: MemoryFile
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
  openDocument({ file }: { file: string }): void
  close(): void
}) {
  const {
    file,
    name,
    icon,
  } = memory
  const {
    text,
    saved,
    error,
    changedUnderEdits,
    keepMine,
    edit,
    takeFile,
    finish,
  } = useMemoryText({
    file,
    entry,
    command,
    connected,
    notify,
  })
  const field = useRef<HTMLTextAreaElement>(null)
  const shown = useRef<HTMLDivElement>(null)
  usePaste({
    field,
    shown,
    text,
    edit,
    notify,
  })
  const isDocumentFile = isInDocuments({ file })
  const isEmpty = !isDocumentFile && !entry?.bytes
  const [
    view,
    setView,
  ] = useState(isEmpty ? 'raw' : isPage({ file }) ? 'page' : 'markdown')

  const place = useMemo(
    () => isDocumentFile ? {
      folder: file.slice(
        0,
        file.lastIndexOf('/'),
      ),
      open: openDocument,
    } : undefined,
    [
      file,
      isDocumentFile,
      openDocument,
    ],
  )

  const finishAndClose = () => {
    finish()
    close()
  }

  return (
    <Dialog
      title={(
        <span className="flex min-w-0 items-center gap-2">
          <Icon name={icon} size={ICON_SIZE.control} />
          <span className="truncate">{name}</span>
        </span>
      )}
      className="h-dialog-height w-dialog-wide"
      actions={(
        <Segmented
          label="Show the memory as"
          value={view}
          options={isPage({ file }) ? PAGE_VIEWS : VIEWS}
          iconsOnPhone
          onChange={({ value }) => setView(value)}
        />
      )}
      close={finishAndClose}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
        {changedUnderEdits && (
          <div role="status" className="flex flex-wrap items-center gap-2 text-ui text-muted">
            <span className="flex-1">This file changed on disk while you edited it.</span>
            <Button variant="surface" onClick={takeFile}>Take the new text</Button>
            <Button variant="surface" onClick={() => void keepMine()}>Keep mine</Button>
          </div>
        )}
        {error && <ErrorBanner role="alert">{error}</ErrorBanner>}
        {view === 'page' && saved !== undefined && (
          <DocumentPage
            key={saved}
            file={file}
            name={name}
            command={command}
            connected={connected}
            close={finishAndClose}
          />
        )}
        {view === 'raw' && (
          <Textarea
            ref={field}
            className="min-h-0 flex-1 overflow-y-auto font-mono"
            aria-label={`${name} text`}
            value={text ?? ''}
            disabled={text === undefined}
            spellCheck={false}
            onChange={event => edit({ text: event.currentTarget.value })}
          />
        )}
        {view === 'markdown' && (
          <div
            ref={shown}
            role="document"
            aria-label={name}
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto rounded-md border border-control px-4 py-3"
          >
            <DocumentPlaceContext value={place}>
              {text && <RichText text={isDocumentFile ? withoutHeader({ text }) : text} />}
            </DocumentPlaceContext>
          </div>
        )}
      </div>
    </Dialog>
  )
}
