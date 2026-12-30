import { waitingOnOwner, waitClockText } from '#tasks/worker-wait.ts'
import type { ContextNote } from './context-notes.ts'
import { reportText } from './wake-items.ts'
import { taskDone } from '#tasks/select.ts'
import { recordContext } from './file-context.ts'
import { WAKE_TURN } from './wake-ids.ts'
import { sessionFields } from '#workers/session-facts.ts'
import type { TitanState } from '#store/model.ts'
import { isCommand, queuedTitanMessages } from '#messages/queue/state.ts'
import { heldByCompaction, missingFromTitan, receivedTexts } from '#messages/received.ts'
import { writtenDown } from '#workers/lost-input.ts'
import { QUIET_REPLY, reportActor, titanDelivery } from './titan.ts'
import { ownerActor } from './actors.ts'
import { taskMention } from '#chat/mentions.ts'
import type { AgentRef } from '#workers/model.ts'
import { readChanges, scanChanges } from '#store/event-log.ts'
import { TITAN_CARD } from './identity.ts'
import { maxResumes, resumesInARow, type CutCause } from '#workers/host.ts'
import { sessionId } from '#workers/session-attachments.ts'
import type { TitanChatQueue } from '#messages/chat-queue.ts'

// One change Titan has not read yet: its event and the card it is about.
export interface QueuedUpdate {
  seq: number
  card: string
  kind?: string
}

export interface TitanQueue {
  chat?: TitanChatQueue
  waiting: QueuedUpdate[]
  reading: QueuedUpdate[]
}

export const REPLY_RULES = [
  'Reply rules: tell the owner at once in plain words with full links when work is ready for review, merged or landed, findings are in, or a failure or blocker cannot be cleared. Send a decision needed from the owner as a task message with --to-owner; add context in chat only when useful.',
  'A result reply stands alone: say the outcome and what happens next, nothing in between (no running checks, and no retries or re-runs that are under way or passed). Never repeat what waits on the owner; the badges on its task cards show it. Say in one sentence when you decide something small under a standing preference.',
  'Only the last message of a turn reaches the owner in full. What you write before a tool call can reach the chat as a note of a sentence or two, so put every answer, proposal and question in the last message; never point to words above it.',
  'Respond to worker messages already settled by standing preferences. On the second or plainly recurring snag, add it to the project’s memory file and tell the owner in one sentence.',
].join('\n')

export const withoutClosingTags = ({ text }: { text: string }) => text.replace(
  /<\/othrys-(wake|context)/gi,
  '<\\/othrys-$1',
)

export function ownerWaitingText({ state }: { state: TitanState }): string {
  const waiting = Object.values(state.cards).filter(card => !taskDone({ card })
    && (card.needsYou || waitingOnOwner({card})))

  return waiting.length ? `Waiting on the owner (${waiting.length}):\n${waiting.slice(
    0,
    20,
  ).map(card => `- ${card.id}: ${withoutClosingTags({
    text: (card.needsYou?.text ?? card.workerLog?.latest?.text ?? '').slice(
      0,
      180,
    ),
  })}`)
    .join('\n')}` : ''
}

export const outageMinutes = ({
  since,
  now,
}: {
  since: string
  now: number
}) => Math.max(
  1,
  Math.round((now - Date.parse(since)) / 60_000),
)

// The first turn after Titan could not start: the owner's messages no turn took, and how much more waits for the next wake.
// carried names the owner's messages the text lists, which Titan takes with it.
export function recapText({
  state,
  since,
  after,
  now,
  why,
}: {
  state: TitanState
  since: string
  after: number
  now: number
  // Why Titan was stopped; an outage when not given.
  why?: string
}): {
  text: string
  carried: string[]
} {
  const minutes = outageMinutes({
    since,
    now,
  })
  const sent = (state.titanMessages ?? []).filter(message =>
    (state.eventIds[message.id] ?? 0) > after)
  const fromOwner = sent.filter(message => !message.toOwner && !message.stopped
    && !message.queued && ownerActor({ actor: message.actor }))
  const unsent = fromOwner.filter(message => message.failure)
  // A message whose turn started has been read; worker reports reach Titan in their own wake.
  const unread = fromOwner.filter(message => !message.failure
    && missingFromTitan({
      state,
      message,
    }))

  const listed = ({ messages }: { messages: typeof sent }) => messages.map(message => {
    const card = message.task ? state.cards[message.task] : undefined
    const task = card ? ` on ${taskMention({
      id: card.id,
      title: card.title,
    })}` : ''

    return `- ${message.at}${task}:\n${withoutClosingTags({ text: message.text })}`
  })

  const reports = sent.filter(message => reportActor({ actor: message.actor })).length

  const text = `<othrys-wake>${[
    why ?? `Why you are woken: back after outage. Othrys could not start you from ${since} until now (${minutes} min).`,
    ...unread.length ? [
      'The owner wrote to you meanwhile and has had no reply; answer these:',
      ...listed({ messages: unread }),
    ] : [],
    ...unsent.length ? [
      'These messages from the owner did not arrive. The owner sees them as not sent and can send them again, so bring them up instead of acting on them:',
      ...listed({ messages: unsent }),
    ] : [],
    ...unread.length || unsent.length ? [] : ['The owner sent you nothing meanwhile.'],
    ...reports ? [`${reports === 1 ? 'A worker report' : `${reports} worker reports`} and any other changes from meanwhile reach you in your next wake.`] : [],
    `If none of this needs the owner, reply only ${QUIET_REPLY}.`,
    REPLY_RULES,
    ownerWaitingText({ state }),
  ].join('\n')}</othrys-wake>`

  return {
    text,
    carried: unread.map(message => message.id),
  }
}

const CUTS: Record<CutCause, {
  cut: string
  tell: string
}> = {
  restart: {
    cut: 'An Othrys server restart',
    tell: 'tell the owner in one line that the restart cut your reply',
  },
  outside: {
    cut: 'Something outside Othrys',
    tell: 'do not repeat the notice the owner already has about it. If a command of yours caused the stop, do not run it again',
  },
  runner: {
    cut: 'A stop of the runner, the process that runs your session,',
    tell: 'tell the owner in one line that it cut your reply. If a command of yours caused the stop, do not run it again',
  },
}

export function findTitanTurnToResume({
  titanId,
  state,
  agent,
  cause,
}: {
  titanId: string
  state: TitanState
  agent: AgentRef
  cause: CutCause
}): {
  resumeAttemptId: string
  resumeMessage: string
  carried: string[]
  messagesInResume: string[]
} | undefined {
  const session = state.sessions?.[sessionId({ agent })]
  const lastFinishedSeq = session?.turnFinishedSeq ?? 0
  const deliveryMatchesLastFinish = session?.titanTurn?.finishedThrough === lastFinishedSeq
  const delivered = deliveryMatchesLastFinish ? session?.titanTurn : undefined
  const turn = session?.turn
  const cutResume = turn?.id.startsWith('resume:') && turn.seq > (delivered?.seq ?? 0)
  const recordedTurn = cutResume ? turn : delivered ?? turn
  const legacyTurn = recordedTurn ? undefined : scanChanges({
    titanId,
    cardId: TITAN_CARD,
    types: [
      'titan.delivered',
      'titan.configured',
    ],
    descending: true,
  }).find(event => {
    if (event.cardId !== TITAN_CARD || !event.id.endsWith(':hosted')) {
      return false
    }

    return event.type === 'titan.delivered'
      ? event.data.session === sessionId({ agent })
      : event.type === 'titan.configured' && event.data.titan?.session === sessionId({ agent })
  })

  const cutTitanTurn = recordedTurn ?? legacyTurn
  const resumes = recordedTurn?.resumes ?? (legacyTurn ? resumesInARow({
    turn: legacyTurn,
    read: ({ seq }) => readChanges({
      titanId,
      seqs: [seq],
    })[0],
  }) : 0)

  if (!cutTitanTurn || resumes >= maxResumes({ cause })) {
    return undefined
  }

  const resumeAttemptId = `resume:${Math.max(
    cutTitanTurn.seq,
    (recordedTurn?.finishedThrough ?? 0) + 1,
  )}`

  if (resumeAttemptId in state.eventIds) {
    return undefined
  }

  const finishedThrough = recordedTurn?.finishedThrough || undefined
  const lastFinishedTurn = finishedThrough ? undefined : scanChanges({
    titanId,
    cardId: TITAN_CARD,
    types: [
      'session.observed',
      'task.edited',
    ],
    before: cutTitanTurn.seq,
    descending: true,
  }).find(event => {
    const fields = sessionFields({ event })

    return fields?.activity === 'finished' && event.actor === 'othrys'
      && fields.agent?.sessionId === agent.sessionId && fields.agent.provider === agent.provider
      && fields.agent.agentId === agent.agentId
  })
  const sourceId = cutTitanTurn.id.replace(
    /:compact:hosted$|:hosted$/,
    '',
  )
  const source = readChanges({
    titanId,
    types: ['titan.message'],
    ids: [sourceId],
  })[0]
  const lastFinishedTurnSeq = Math.min(
    finishedThrough ?? lastFinishedTurn?.seq ?? 0,
    source ? source.seq - 1 : Infinity,
  )
  const handed = queuedTitanMessages({ state })
    .filter(message => state.messageQueue?.handed?.includes(message.id) && !isCommand({ message }))
  const notForThisTurn = new Set((state.titanMessages ?? [])
    .filter(message => message.stopped || message.queued && !message.received)
    .map(message => message.id))
  const written: string[] = []
  const handedAgain: string[] = []

  for (const event of scanChanges({
    titanId,
    types: [
      'titan.message',
      'titan.input',
    ],
    after: lastFinishedTurnSeq,
  })) {
    if (event.type === 'titan.message' && ownerActor({ actor: event.actor })) {
      written.push(event.id)
    } else if (event.type === 'titan.input' && event.data.state === 'sent') {
      handedAgain.push(event.data.message)
    }
  }

  const cutAfterRefusal = (state.titanMessages ?? []).filter(message => !message.received
    && handedAgain.includes(message.id) && !written.includes(message.id))
  const unansweredMessages = [
    ...cutAfterRefusal.map(message => message.id),
    ...written,
  ].filter(id => !notForThisTurn.has(id))

  const held = heldByCompaction({ state })
  const unconfirmed = (state.titanMessages ?? []).filter(message => message.awaitsReceipt
    && !message.received && !message.failure && !held.has(message.id) && !isCommand({ message })
    && unansweredMessages.includes(message.id))
  const taken = writtenDown({
    agent,
    sent: unconfirmed,
    confirmed: receivedTexts({ messages: state.titanMessages }),
  })
  const neverTaken = unconfirmed.filter(({ id }) => taken && !taken.has(id))
  const toHandOver = [
    ...neverTaken,
    ...handed,
  ]
  const toRead = unansweredMessages.filter(id => !neverTaken.some(message => message.id === id))

  const wakeThroughSeq = WAKE_TURN.exec(cutTitanTurn.id)?.[1]
  const isStallCheck = /^(stall|wait|unconfirmed):/.test(cutTitanTurn.id)
  const unfinishedWork: string[] = []

  if (unansweredMessages.length || handed.length) {
    unfinishedWork.push('the owner messages listed below')
  }

  if (wakeThroughSeq) {
    const wakeCheckPhrase = `a wake check through seq ${wakeThroughSeq}`
    unfinishedWork.push(wakeCheckPhrase)
  }

  if (isStallCheck) {
    const stallCheckPhrase = 'a stall check'
    unfinishedWork.push(stallCheckPhrase)
  }

  const interruptedWork = unfinishedWork.join(' and ') || 'a turn'
  const ownerReads = [
    ...toRead.map(id => `Read owner message ${JSON.stringify(id)} in titan.log in full.`),
    ...toHandOver.map(message => `Owner message:\n${withoutClosingTags({ text: titanDelivery({ message }) })}`),
  ]

  const {
    cut,
    tell,
  } = CUTS[cause]

  return {
    resumeAttemptId,
    carried: toHandOver.map(message => message.id),
    messagesInResume: [
      ...unansweredMessages,
      ...handed.map(message => message.id),
    ],
    resumeMessage: `<othrys-wake>${cut} cut your last turn before you answered ${interruptedWork}. ${recordContext({ titanId })} Answer what is still open and ${tell}.\n${[...ownerReads].join('\n')}\n${ownerWaitingText({ state })}\n${REPLY_RULES}</othrys-wake>`,
  }
}

export function currentWakeText({
  titanId,
  state,
  notes,
  toProcess = true,
}: {
  titanId: string
  state: TitanState
  notes?: ContextNote[]
  toProcess?: boolean
}): string {
  const items = notes ?? []
  const details = items.map(note => `record ${JSON.stringify(note.id)}: ${withoutClosingTags({text:reportText({note})})}`)
  const clocks = [...new Set(items.flatMap(note => note.task ?? []))].map(task =>
    `${task}: ${waitClockText({
      line:state.cards[task]?.workerLog?.latest,
      now:Date.now(),
    })}`)

  if (!toProcess) {
    return `<othrys-wake>The news of your cards and schedules supplied with this turn is for awareness, with nothing to mark processed. The owner already sees on a card what waits on them. If nothing in it needs an action from you, reply only ${QUIET_REPLY}. ${recordContext({ titanId })}\n${REPLY_RULES}</othrys-wake>`
  }

  return `<othrys-wake>Check the current open items supplied with this turn, once each. Items stay open until you mark their record handled with othrys titan processed. If an item was missed on your last turn, this is its one reminder.
${details.join('\n')}
${clocks.join('\n')}
${recordContext({titanId})}
${REPLY_RULES}</othrys-wake>`
}
