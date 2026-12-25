import type { Command } from '#web-connection/connection.ts'
import { shownScheme } from '#web-drawings/drawing-bar.tsx'
import { DrawingPage } from '#web-drawings/drawing-page.tsx'
import { useCachedList } from '#web-shared/cached-list.ts'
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
  const {
    value: address,
    error,
  } = useCachedList<string>({
    key: `document-page:${file}`,
    connected,
    open: false,
    fetch: async () => String((await command({
      name: 'documents',
      args: [
        'page',
        file,
      ],
    })).address),
  })

  if (error) {
    return <ErrorBanner role="alert">{error}</ErrorBanner>
  }

  return address && (
    <DrawingPage
      title={name}
      address={address}
      base={{ scheme: shownScheme() }}
      className="min-h-0 w-full flex-1 rounded-md"
      onEscape={close}
    />
  )
}
