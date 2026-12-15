import type { Live } from '#core/host-types.ts'
import type { HostedEvent } from './provider.ts'

export type SessionRequest = {
  kind: 'context'
  compacted?: boolean
} | { kind: 'turnEnd' }

interface Answers {
  context: string
  turnEnd: string | undefined
}

// What an agent session may ask the rest of Othrys for, as plain data. Main answers on demand from its current
// state, so the session reads none of it itself.
export interface MainAnswers {
  // A session skips the step a request serves when main does not answer that kind.
  answers({ kind }: { kind: SessionRequest['kind'] }): boolean
  // eslint-disable-next-line othrys/object-params -- a request is one value that crosses the seam whole.
  ask<Kind extends SessionRequest['kind']>(request: Extract<SessionRequest, { kind: Kind }>): Promise<Answers[Kind]>
}

export function mainAnswers({
  context,
  turnEnd,
}: {
  context?({ compacted }: { compacted?: boolean }): Promise<string>
  turnEnd?(): Promise<string | undefined>
}): MainAnswers {
  return {
    answers: ({ kind }) => (kind === 'context' ? context : turnEnd) !== undefined,
    // eslint-disable-next-line othrys/object-params -- a request is one value that crosses the seam whole.
    ask: (async (request: SessionRequest) => request.kind === 'context'
      ? context!({ compacted: request.compacted })
      : turnEnd!()) as MainAnswers['ask'],
  }
}

// What Othrys tells a running session. Opening one is Provider.open.
export type SessionCommand =
  | {
    kind: 'send'
    input: Parameters<Live['input']['push']>[0]
  }
  | {
    kind: 'interrupt'
    cancelQueued: boolean
  }
  | {
    kind: 'set'
    setting: string
    value: string
  }
  | { kind: 'close' }

// What a session reports, numbered in the order it reported them so a reader can say where it stopped.
export interface SessionEvent {
  cursor: number
  event: HostedEvent
}

export async function* withCursors({
  events,
}: {
  events: AsyncIterable<HostedEvent>
}): AsyncGenerator<SessionEvent> {
  let cursor = 0

  for await (const event of events) {
    cursor += 1

    yield {
      cursor,
      event,
    }
  }
}

export function sessionCommand({
  entry,
  command,
}: {
  entry: Pick<Live, 'input' | 'session'>
  command: SessionCommand
}): void | Promise<void> {
  switch (command.kind) {
    case 'send':
      return entry.input.push(command.input)
    case 'interrupt':
      return entry.session?.interrupt({ cancelQueued: command.cancelQueued }) ?? Promise.resolve()
    case 'set':
      return entry.session?.set({
        setting: command.setting,
        value: command.value,
      }) ?? Promise.resolve()
    case 'close':
      return entry.session?.close()
  }
}
