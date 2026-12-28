import type { Command } from '#web-connection/connection.ts'
import type { AgentConfig } from '#workers/model.ts'
import { DEFAULT_HARNESS } from '#agents/providers.ts'
import { TITAN_CARD } from '#titan/identity.ts'

const QUEUE_FLAG = '--queue'

export const replyArgs = ({
  card,
  text,
  id,
  queue,
}: {
  card: string
  text: string
  id: string
  queue?: boolean
}) => {
  const args = [
    card,
    text,
    id,
  ]

  return queue ? [
    ...args,
    QUEUE_FLAG,
  ] : args
}

export const repliesQueued = ({ args }: { args: string[] }) => args[3] === QUEUE_FLAG

export function sendChatMessage({
  command,
  card,
  text,
  id,
  agent = { harness: DEFAULT_HARNESS },
  outside = false,
  toTitan = false,
  queue = false,
  onChecking,
  ownedByMessage,
}: {
  command: Command
  card: string
  text: string
  id: string
  agent?: AgentConfig
  outside?: boolean
  toTitan?: boolean
  queue?: boolean
  onChecking?(): void
  ownedByMessage?: boolean
}) {
  const queued = queue ? [QUEUE_FLAG] : []

  if (card === TITAN_CARD) {
    return command({
      name: 'titan',
      args: [
        'send',
        `--text=${text}`,
        '--event-id',
        id,
        ...queued,
      ],
      onChecking,
      ownedByMessage,
    })
  }

  if (toTitan) {
    return command({
      name: 'titan',
      args: [
        'send',
        '--task',
        card,
        `--text=${text}`,
        '--event-id',
        id,
        ...queued,
      ],
      onChecking,
      ownedByMessage,
    })
  }

  return command({
    name: outside ? 'reply' : 'task',
    args: outside ? [
      card,
      text,
      id,
    ] : [
      ...cardSendArgs({
        card,
        text,
        id,
        agent,
      }),
      ...queued,
    ],
    onChecking,
    ownedByMessage,
  })
}

function cardSendArgs({
  card,
  text,
  id,
  agent,
}: {
  card: string
  text: string
  id: string
  agent: AgentConfig
}): string[] {
  const args = [
    'send',
    card,
    `--text=${text}`,
    '--harness',
    agent.harness,
    '--event-id',
    id,
  ]

  for (const field of [
    'account',
    'model',
    'effort',
  ] as const) {
    if (agent[field]) {
      args.push(
        `--${field}`,
        agent[field],
      )
    }
  }

  return args
}
