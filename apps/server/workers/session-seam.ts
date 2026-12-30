import type { Live } from '#workers/hosting/host-types.ts'
import type { HostedSession } from '#agents/provider.ts'

const CONTEXT_AVAILABILITY_POLL_MS = 20

type ContextRequest = {
  kind: 'context'
  text?: string
  compacted?: boolean
  snapshot?: boolean
}

type TurnEndRequest = {
  kind: 'turnEnd'
  text?: never
  compacted?: never
  snapshot?: never
}

export type SessionRequest = ContextRequest | TurnEndRequest
export type MainAnswers = ReturnType<typeof mainAnswers>

export function mainAnswers({
  context,
  turnEnd,
}: {
  context?({
    compacted,
    snapshot,
    text,
  }: {
    compacted?: boolean
    snapshot?: boolean
    text?: string
  }): Promise<string>
  turnEnd?(): Promise<string | undefined>
}) {
  function ask({ kind }: ContextRequest): Promise<string>
  function ask({ kind }: SessionRequest): Promise<string | undefined>

  async function ask({
    kind,
    compacted,
    snapshot,
    text,
  }: SessionRequest): Promise<string | undefined> {
    if (kind === 'context' && context) {
      return context({
        compacted,
        snapshot,
        text,
      })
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

export function cachedSessionContext({
  available,
  context,
}: {
  available(): boolean
  context({
    compacted,
    snapshot,
  }: {
    compacted?: boolean
    snapshot?: boolean
  }): Promise<string>
}) {
  let cached = ''

  return async ({
    compacted,
    snapshot,
  }: {
    compacted?: boolean
    snapshot?: boolean
  }): Promise<string> => {
    if (!snapshot && !compacted) {
      return ''
    }

    if (!available()) {
      return cached
    }

    let timer: ReturnType<typeof setInterval> | undefined
    const detached = new Promise<string>(resolve => {
      timer = setInterval(
        () => {
          if (!available()) {
            resolve(cached)
          }
        },
        CONTEXT_AVAILABILITY_POLL_MS,
      )
    })
    let text: string

    try {
      text = await Promise.race([
        context({
          compacted,
          snapshot: true,
        }),
        detached,
      ])
    } finally {
      clearInterval(timer)
    }

    if (text) {
      cached = text
    }

    return cached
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
