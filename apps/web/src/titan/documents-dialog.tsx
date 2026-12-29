import { useEffect, useRef, useState } from 'react'
import type { DocumentEntry } from '#documents/list.ts'
import type { Command } from '#web-connection/connection.ts'
import { useCachedList } from '#web-shared/cached-list.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { MatchedText } from '#web-shared/ui/matched-text.tsx'
import { SearchedList, useListSearch } from '#web-shared/ui/searched-list.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'

const ROWS_BEFORE_END = '400px'

interface DocumentsPage {
  documents: DocumentEntry[]
  total: number
}

export function DocumentsDialog({
  titan,
  titanName,
  command,
  open,
  close,
}: {
  titan: string
  titanName({ id }: { id: string }): string
  command: Command
  open({ document }: { document: DocumentEntry }): void
  close(): void
}) {
  const search = useListSearch()
  const query = search.query.trim()
  const read = async ({ after }: { after: number }) => await command({
    name: 'documents',
    args: [
      'list',
      titan,
      String(after),
      query,
    ],
  }) as unknown as DocumentsPage
  const newest = useCachedList<DocumentsPage>({
    key: `documents:${titan}:${query}`,
    connected: true,
    open: true,
    fetch: () => read({ after: 0 }),
  })
  const [
    older,
    setOlder,
  ] = useState<{
    below?: DocumentsPage
    documents: DocumentEntry[]
  }>({ documents: [] })
  const [
    olderError,
    setError,
  ] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const loading = useRef(false)
  const [
    shown,
    setShown,
  ] = useState(newest.value)

  if (newest.value && newest.value !== shown) {
    setShown(newest.value)
  }

  const first = newest.value ?? shown
  const pending = !newest.value && !newest.error
  const documents = [
    ...first?.documents ?? [],
    ...older.below === first ? older.documents : [],
  ]
  const error = olderError || newest.error
  const more = !first || documents.length < first.total

  const load = async () => {
    if (loading.current || pending || !first) {
      return
    }

    loading.current = true

    try {
      const page = await read({ after: documents.length })
      setOlder({
        below: first,
        documents: [
          ...documents.slice(first.documents.length),
          ...page.documents,
        ],
      })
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
      first,
      older,
      more,
      error,
    ],
  )

  return (
    <Dialog title={titan ? `Documents of ${titanName({ id: titan })}` : 'Documents shared by all'} className="h-dialog-height w-dialog-wide" close={close}>
      <SearchedList
        label="Search documents"
        search={search}
        hits={first && documents.length}
        pending={pending}
        open={({ index }) => open({ document: documents[index]! })}
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2 pt-0">
          {error && <ErrorBanner role="alert">{error}</ErrorBanner>}
          <ul>
            {documents.map((
              document,
              index,
            ) => (
              <li key={document.file}>
                <Button
                  {...search.row({ index })}
                  variant="menu-choice"
                  className="w-full enabled:hover:bg-hover data-marked:bg-hover"
                  onClick={() => open({ document })}
                >
                  <Icon name={document.drawing ? 'image' : 'file'} size={ICON_SIZE.control} />
                  <span className="flex flex-col gap-0.5 [&_mark]:bg-gold-wash [&_mark]:text-inherit">
                    <b><MatchedText text={document.title} ranges={document.titleRanges ?? []} /></b>
                    {document.excerpt && <span className="truncate text-meta"><MatchedText {...document.excerpt} /></span>}
                    <span className="text-meta text-muted">
                      {[
                        document.titan && titanName({ id: document.titan }),
                        document.project,
                        document.task,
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
      </SearchedList>
    </Dialog>
  )
}
