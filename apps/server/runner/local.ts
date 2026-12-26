import { setImmediate } from 'node:timers'
import type { Provider } from '#agents/provider.ts'
import type { ProviderId } from '#agents/providers.ts'
import { runnerClient } from './client.ts'
import type { FromRunner, ToRunner } from './frames.ts'
import { runnerSessions } from './sessions.ts'

// The other side reads a frame on a later turn and as plain data, as it does over a socket.
const later = <Frame>({ receive }: { receive({ frame }: { frame: Frame }): void }) => ({ frame }: { frame: Frame }) => {
  const line = JSON.stringify(frame)
  setImmediate(() => receive({ frame: JSON.parse(line) as Frame }))
}

// Both sides of the link in one process.
export function localRunner({ providers }: { providers: Record<ProviderId, Pick<Provider, 'open'>> }) {
  const client = runnerClient({
    send: later<ToRunner>({ receive: ({ frame }) => sessions.receive({ frame }) }),
  })
  const sessions = runnerSessions({
    providers,
    send: later<FromRunner>({ receive: ({ frame }) => client.receive({ frame }) }),
  })

  return { open: client.open }
}
