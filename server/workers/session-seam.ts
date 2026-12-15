import type { Live } from '#core/host-types.ts'
import type { HostedEvent, HostedSession } from './provider.ts'

type ContextRequest = {
  kind: 'context'
  compacted?: boolean
}

type TurnEndRequest = {
  kind: 'turnEnd'
  compacted?: never
}

type SessionRequest = ContextRequest | TurnEndRequest
export type MainAnswers = ReturnType<typeof mainAnswers>

export function mainAnswers({
  context,
  turnEnd,
}: {
  context?({ compacted }: { compacted?: boolean }): Promise<string>
  turnEnd?(): Promise<string | undefined>
}) {
  function ask({ kind }: ContextRequest): Promise<string>
  function ask({ kind }: TurnEndRequest): Promise<string | undefined>
  function ask({ kind }: SessionRequest): Promise<string | undefined>

  async function ask({
    kind,
    compacted,
  }: SessionRequest): Promise<string | undefined> {
    if (kind === 'context' && context) {
      return context({ compacted })
    }

    if (kind === 'turnEnd' && turnEnd) {
      return turnEnd()
    }

    throw new TypeError(`Main does not answer ${kind} requests`)
  }

  return {
    answers: ({ kind }: { kind: SessionRequest['kind'] }) => (kind === 'context' ? context : turnEnd) !== undefined,
    ask,
  }
}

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
  entry: {
    input: Live['input']
    session?: Pick<HostedSession, 'interrupt' | 'set' | 'close'>
  }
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
