import { useEffect, useRef, useState } from 'react'
import type { DocumentPageAnswer } from '#documents/page.ts'
import type { Command } from '#web-connection/connection.ts'
import { shownScheme } from '#web-drawings/drawing-bar.tsx'
import { DrawingPage, type Scroll } from '#web-drawings/drawing-page.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'

export function DocumentPage({
  file,
  name,
  command,
  connected,
  close,
}: {
  file: string
  name: string
  command: Command
  connected: boolean
  close(): void
}) {
  const [
    pages,
    setPages,
  ] = useState<DocumentPageAnswer[]>([])
  const [
    error,
    setError,
  ] = useState('')
  const scroll = useRef<Scroll>({
    x: 0,
    y: 0,
  })
  const isWhole = pages.at(-1)?.whole === true

  useEffect(
    () => {
      if (!connected || isWhole) {
        return
      }

      let gone = false
      const ask = async ({ packed }: { packed: boolean }) => await command({
        name: 'documents',
        args: [
          'page',
          file,
          ...(packed ? ['packed'] : []),
        ],
      }) as unknown as DocumentPageAnswer

      const add = ({ page }: { page: DocumentPageAnswer }) => {
        if (!gone) {
          setError('')
          setPages(shown => page.whole ? [
            ...shown,
            page,
          ] : [page])
        }
      }

      const open = async () => {
        const first = await ask({ packed: false })
        add({ page: first })

        if (!first.whole) {
          const packed = await ask({ packed: true }).catch(() => first)

          if (packed.whole) {
            add({ page: packed })
          }
        }
      }

      open().catch((failure: Error) => {
        if (!gone) {
          setError(failure.message)
        }
      })

      return () => {
        gone = true
      }
    },
    [
      command,
      connected,
      file,
    ],
  )

  if (error && !pages.length) {
    return <ErrorBanner role="alert">{error}</ErrorBanner>
  }

  return (
    <div className="relative min-h-0 flex-1">
      {pages.map((
        {
          address,
          whole,
        },
        index,
      ) => {
        const waits = index > 0

        return (
          <DrawingPage
            key={whole ? 'whole' : 'plain'}
            title={name}
            address={address}
            base={{ scheme: shownScheme() }}
            scroll={scroll}
            still={waits}
            className={`absolute inset-0 size-full rounded-md ${waits ? 'pointer-events-none opacity-0' : ''}`}
            onPlaced={() => {
              if (waits) {
                setPages(shown => shown.slice(-1))
              }
            }}
            onEscape={close}
          />
        )
      })}
    </div>
  )
}
