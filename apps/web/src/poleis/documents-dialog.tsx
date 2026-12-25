import { useEffect, useRef, useState } from 'react'
import type { DocumentEntry } from '#documents/list.ts'
import type { Command } from '#web-connection/connection.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'

const ROWS_BEFORE_END = '400px'

export function DocumentsDialog({
  polis,
  titanName,
  command,
  open,
  close,
}: {
  polis: string
  titanName({ id }: { id: string }): string
  command: Command
  open({ document }: { document: DocumentEntry }): void
  close(): void
}) {
  const [
    documents,
    setDocuments,
  ] = useState<DocumentEntry[]>([])
  const [
    total,
    setTotal,
  ] = useState<number>()
  const [
    error,
    setError,
  ] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const loading = useRef(false)
  const more = total === undefined || documents.length < total

  const load = async () => {
    if (loading.current) {
      return
    }

    loading.current = true

    try {
      const page = await command({
        name: 'documents',
        args: [
          'list',
          polis,
          String(documents.length),
        ],
      }) as unknown as {
        documents: DocumentEntry[]
        total: number
      }
      setDocuments(shown => [
        ...shown,
        ...page.documents,
      ])
      setTotal(page.total)
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      loading.current = false
    }
  }

  useEffect(
    () => {
      const mark = end.current

      if (!mark || !more || error) {
        return
      }

      const observer = new IntersectionObserver(
        ([entry]) => {
          if (entry?.isIntersecting) {
            void load()
          }
        },
        {
          root: mark.parentElement,
          rootMargin: ROWS_BEFORE_END,
        },
      )
      observer.observe(mark)

      return () => observer.disconnect()
    },
    [
      documents,
      more,
      error,
    ],
  )

  return (
    <Dialog title={polis ? `Documents of ${polis}` : 'Documents shared by all'} className="h-dialog-height w-dialog-wide" close={close}>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
        {error && <ErrorBanner role="alert">{error}</ErrorBanner>}
        <ul>
          {documents.map(document => (
            <li key={document.file}>
              <Button variant="menu-choice" className="w-full enabled:hover:bg-hover" onClick={() => open({ document })}>
                <Icon name="file" size={ICON_SIZE.control} />
                <span className="flex flex-col gap-0.5">
                  <b>{document.title}</b>
                  <span className="text-meta text-muted">
                    {[
                      document.titan && titanName({ id: document.titan }),
                      document.project,
                      document.date,
                    ].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </Button>
            </li>
          ))}
        </ul>
        <div ref={end} role="status" className="px-2 text-muted">{more && !error ? 'Loading documents…' : ''}</div>
      </div>
    </Dialog>
  )
}
