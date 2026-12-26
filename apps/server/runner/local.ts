import { setImmediate } from 'node:timers'
import type { Provider } from '#agents/provider.ts'
import type { ProviderId } from '#agents/providers.ts'
import { runnerClient } from './client.ts'
import type { FromRunner, ToRunner } from './frames.ts'
import { runnerSessions } from './sessions.ts'

type Receive<Frame> = ({ frame }: { frame: Frame }) => void

const later = <Frame>({ receive }: { receive: Receive<Frame> }): Receive<Frame> => ({ frame }) => {
  const line = JSON.stringify(frame)
  setImmediate(() => receive({ frame: JSON.parse(line) as Frame }))
}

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
