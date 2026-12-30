import { ownerActor } from '#titan/actors.ts'
import { RECORD_ASK } from './about.ts'
import { STEERING_NOTICE } from './steering-text.ts'
import { TitanError } from '#store/errors.ts'
import { nativeHome } from '#store/native-home.ts'
import type { SteeringClaim } from '#workers/model.ts'
import { recordContext } from '#titan/file-context.ts'
import type { ReplyState } from '#workers/model.ts'

export interface NotificationResult {
  result: 'delivered' | 'unknown' | 'failed' | 'deferred' | 'gone'
  busy?: true
  detail?: string
}

export function notificationState({ state }: { state: ReplyState }): NotificationResult['result'] {
  switch (state) {
    case 'delivered': return 'delivered'
    case 'failed': return 'failed'
    default: return 'unknown'
  }
}

export function notificationReceipt({ result }: NotificationResult): ReplyState {
  switch (result) {
    case 'delivered': return 'delivered'
    case 'failed':
    case 'gone': return 'failed'
    default: return 'delivery_unknown'
  }
}

// The owner's instructions themselves, first time they reach the worker; the inbox keeps them as the record.
export function steeringMessages({
  task,
  titanId,
  messages,
}: {
  task: string
  titanId: string
  messages: {
    id: string
    text: string
    actor: string
  }[]
}): string {
  const fromOwner = messages.some(message => ownerActor({ actor: message.actor }))

  return [
    `${messagesOpening({ task })}${JSON.stringify(messages.map(message => message.id))}):`,
    messages.map(message => message.text).join('\n\n---\n\n'),
    ...fromOwner ? [RECORD_ASK] : [],
    `Othrys marks them read once you receive this. ${recordContext({
      titanId,
      task,
    })} Apply them in order and report progress and blockers separately. A repeated notice is not a new instruction.`,
  ].join('\n\n')
}

export function steeringNotice({
  task,
  titanId,
  ids,
  claim,
}: {
  task: string
  titanId: string
  ids: string[]
  claim: SteeringClaim
}): string {
  const assignment = nativeHome().references({ titan: titanId })
    .newestIdAt({ position: claim.generation })

  if (assignment === undefined) {
    throw new TitanError({
      code: 'STALE_CLAIM',
      message: 'The inbox assignment has no durable record reference',
    })
  }

  const quote = ({ value }: { value: string }) => `'${value.replace(
    /'/g,
    "'\\''",
  )}'`
  const acknowledgement = ids.map(id => [
    'othrys task ack',
    quote({ value: task }),
    quote({ value: id }),
    '--session',
    quote({ value: claim.session }),
    '--generation',
    quote({ value: JSON.stringify({ native: assignment }) }),
    '--titan',
    quote({ value: titanId }),
  ].join(' ')).join('\n')

  return `${STEERING_NOTICE}${JSON.stringify(ids)}. ${recordContext({
    titanId,
    task,
  })} Read the full instructions before acknowledging these exact IDs with the supplied assignment reference:\n${acknowledgement}\nAn acknowledgement means read, never completed work. Apply the pending messages in order; report progress and blockers separately. A repeated notice is not a new instruction. Do not repeat an effect already checkpointed.`
}

function readIds({ json }: { json: string }): string[] {
  try {
    const ids: unknown = JSON.parse(json)

    return Array.isArray(ids) && ids.every(id => typeof id === 'string') ? ids : []
  } catch {
    return []
  }
}

const messagesOpening = ({ task }: { task: string }) => `New instructions for task ${task}, in order (Othrys inbox IDs `

export function readSteeringMessages({
  text,
  task,
}: {
  text: string
  task: string
}): string[] {
  const prefix = messagesOpening({ task })
  const end = text.indexOf('):\n')

  if (!text.startsWith(prefix) || end < prefix.length) {
    return []
  }

  return readIds({
    json: text.slice(
      prefix.length,
      end,
    ),
  })
}

// The inbox messages an input stands for, in words or by ID, and the text a resumed turn puts before them.
export function splitInboxInput({
  text,
  task,
}: {
  text: string
  task: string
}): {
  before: string
  ids: string[]
} {
  if (text.startsWith(STEERING_NOTICE)) {
    const [json = ''] = text.slice(STEERING_NOTICE.length).split('. ')

    return {
      before: '',
      ids: readIds({ json }),
    }
  }

  const start = text.indexOf(messagesOpening({ task }))

  if (start < 0) {
    return {
      before: text,
      ids: [],
    }
  }

  return {
    before: text.slice(
      0,
      start,
    ),
    ids: readSteeringMessages({
      text: text.slice(start),
      task,
    }),
  }
}
