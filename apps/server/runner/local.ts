import { setImmediate } from 'node:timers'
import type { Provider } from '#agents/provider.ts'
import type { ProviderId } from '#agents/providers.ts'
import { runnerClient } from './client.ts'
import type { FromRunner, ToRunner } from './frames.ts'
import { runnerSessions } from './sessions.ts'

const later = <Frame>({ receive }: { receive({ frame }: { frame: Frame }): void }) => ({ frame }: { frame: Frame }) => {
  const line = JSON.stringify(frame)
  setImmediate(() => receive({ frame: JSON.parse(line) as Frame }))
}

export function localRunner({ providers }: { providers: Record<ProviderId, Provider> }) {
  const client = runnerClient({
    send: later<ToRunner>({ receive: ({ frame }) => sessions.receive({ frame }) }),
  })
  const sessions = runnerSessions({
    providers,
    send: later<FromRunner>({ receive: ({ frame }) => client.receive({ frame }) }),
  })

  return { open: client.open }
}
