import { TITAN_ACTOR, ownerActor, localAgentName } from '#titan/actors.ts'
import { titanDelivery,QUIET_REPLY,reportActor } from '#titan/titan.ts'
import { taskMentions } from './mentions.ts'
import type { TitanMessage } from '#titan/model.ts'
import type { ThreadEntry } from './transcripts-read.ts'
import { withoutInjected } from '#oracle/text.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { serverCommandText } from '#upgrade/model.ts'
import { sendOrder } from './thread-order.ts'

// One of the owner's messages shown in the thread.
interface Owned {
  message: TitanMessage
  entry: ThreadEntry
  // The words a transcript copy of this message can have.
  copies: Set<string>
  // The words of the transcript copy shown for it.
  copy?: string
}

// An owned message shown by its transcript copy, which has a time.
type ShownCopy = Owned & {
  entry: ThreadEntry & { at: string }
  copy: string
}

export function leadingTask({ entry }: { entry: Pick<ThreadEntry, 'task' | 'text'> }) {
  if (!entry.task || entry.task === TITAN_CARD) {
    return undefined
  }

  const mentioned = taskMentions({ text: entry.text }).some(mention => mention.id === entry.task)

  return mentioned ? undefined : entry.task
}

export const ownMessage = ({ entry }: { entry: ThreadEntry }) =>
  entry.kind === 'message' && [
    'user',
    'You',
  ].includes(entry.role)

export function messageInConversation({
  message,
  task,
}: {
  message: Pick<TitanMessage, 'kind' | 'task' | 'quotaAccount'>
  task?: string
}): boolean {
  if (message.quotaAccount) {
    return false
  }

  if (task !== undefined) {
    return message.task === task
  }

  return message.kind !== 'divider' || !message.task
}

export const milestoneLabels = ({ messages }: { messages: TitanMessage[] }) =>
  new Map(messages.filter(message => message.kind === 'divider').map(message => [
    message.id,
    message.text,
  ]))

export interface TurnTiming {
  start: string
  end: string
  // The task the reply opens with when its words don't mention it.
  task?: string
}

export function withoutQuietLine({ entry }: { entry: ThreadEntry }): ThreadEntry {
  if (entry.kind !== 'message' || !entry.role.startsWith('assistant')) {
    return entry
  }

  const text = entry.text.trimEnd()
  const lastLineStart = text.lastIndexOf('\n') + 1
  const lastLine = text.slice(lastLineStart).trim()
  const lastLineIsOrMayBecomeQuietReply = entry.streaming
    ? QUIET_REPLY.startsWith(lastLine)
    : lastLine === QUIET_REPLY

  return lastLineIsOrMayBecomeQuietReply ? {
    ...entry,
    text: text.slice(
      0,
      lastLineStart,
    ),
  } : entry
}

const quietReply = ({ entry }: { entry: ThreadEntry }) => entry.text.trim() !== ''
  && withoutQuietLine({ entry }).text.trim() === ''

export const injectedInstructions = ({
  entry,
  provider,
}: {
  entry: ThreadEntry
  provider?: string
}) => provider === 'codex' && ownMessage({ entry }) && /^# AGENTS\.md instructions(?: for [^\n]*)?\s*(?:<INSTRUCTIONS>[\s\S]*<\/INSTRUCTIONS>\s*)?$/.test(entry.text.trim())

// KEEP: Sessions carried to Pi before 2026-12-29 hold the earlier agent's tool calls and results as text.
export const copiedToolText = ({
  entry,
  provider,
}: {
  entry: ThreadEntry
  provider?: string
}) => provider === 'pi' && entry.kind === 'message'
  && /^\[tool (?:call \S+: |result: )[\s\S]*\]$/.test(entry.text.trim())

export const normalizedMessageText = ({ text }: { text: string }) => text.trim().replace(
  /\s+/g,
  ' ',
)

const deliveredWordsByMessage = new WeakMap<TitanMessage, Set<string>>()

export const deliveredWords = ({ message }: { message: TitanMessage }) => {
  const cached = deliveredWordsByMessage.get(message)

  if (cached) {
    return cached
  }

  const text = message.details ? `${message.text}\n\n${message.details}` : message.text
  const sent = message.context ? `${text}\n\n${message.context}` : text
  const deliveredWithLegacyForms = [
    titanDelivery({ message }),
    text,
    sent,
  ]

  if (!reportActor({ actor: message.actor })) {
    deliveredWithLegacyForms.push(
      withoutInjected({ text }),
      withoutInjected({ text: sent }),
    )
  }

  const words = new Set(deliveredWithLegacyForms.map(copy => normalizedMessageText({ text: copy })))
  deliveredWordsByMessage.set(
    message,
    words,
  )

  return words
}

function messageRole({
  message,
  titanRole,
}: {
  message: TitanMessage
  titanRole: string
}) {
  if (message.actor === TITAN_ACTOR) {
    return titanRole
  }

  if (message.toOwner) {
    return message.actor
  }

  return message.actor === 'othrys' ? 'Othrys' : 'user'
}

export function messageText({ message }: { message: TitanMessage }) {
  const entered = message.enteredText ?? message.text

  return message.details ? `${entered}\n\n${message.details}` : entered
}

export function withoutQueuedCopies({
  messages,
  entries,
}: {
  messages: TitanMessage[]
  entries: ThreadEntry[]
}) {
  const ids = new Set(messages.map(message => message.id))
  const removed = new Set(messages.filter(message => message.removed).map(message => message.id))
  const queued = new Set(messages.filter(message => message.queued && !message.removed)
    .map(message => messageText({ message }).trim()))
  const batchCopy = ({ entry }: { entry: ThreadEntry }) => queued.size > 0 && ownMessage({ entry })
    && !ids.has(entry.id) && entry.text.split('\n\n').every(part => queued.has(part.trim()))

  return entries.filter(entry => !batchCopy({ entry }))
    .map(entry => removed.has(entry.id) ? {
      ...entry,
      removed: true,
    } : entry)
}

export function messageEntry({
  message,
  boundaries = false,
  titanRole = 'assistant',
}: {
  message: TitanMessage
  boundaries?: boolean
  titanRole?: string
}): ThreadEntry {
  return {
    id: message.id,
    reference: message.id,
    sender: localAgentName({ actor: message.actor }),
    kind: message.kind === 'divider' ? 'divider' : 'message',
    role: messageRole({
      message,
      titanRole,
    }),
    final: message.actor === TITAN_ACTOR ? true : undefined,
    text: messageText({ message }),
    at: message.at,
    hidden: boundaries && message.kind !== 'divider'
      && (message.actor === 'othrys' || message.id.endsWith(':line')),
    task: message.task || undefined,
    commit: message.commit,
  }
}

export function messageCopies({
  messages,
  transcript,
}: {
  messages: TitanMessage[]
  transcript: ThreadEntry[]
}) {
  const replaced = new Set<ThreadEntry>()
  const ownCopies = new Map(transcript.filter(entry => ownMessage({ entry })).map(entry => [
    entry,
    normalizedMessageText(entry),
  ]))

  const claims = new Map<TitanMessage, ThreadEntry>(), claimed = new Set<ThreadEntry>()

  if (!ownCopies.size) {
    return {
      ownCopies,
      claims,
      replaced,
      claimed,
    }
  }

  const pairable = messages.filter(message => message.actor !== TITAN_ACTOR && message.actor !== 'othrys' && !message.stopped)
  const messageIds = new Set(messages.map(message => message.id))
  const byInput = new Map<string, ThreadEntry[]>()
  const byWords = new Map<string, ThreadEntry[]>()
  const positions = new Map<ThreadEntry, number>()

  for (const [
    entry,
    words,
  ] of ownCopies) {
    positions.set(
      entry,
      positions.size,
    )

    if (entry.inputUuid !== undefined) {
      const parts = byInput.get(entry.inputUuid) ?? []
      parts.push(entry)
      byInput.set(
        entry.inputUuid,
        parts,
      )
    }

    const recordedInput = entry.inputUuid !== undefined && messageIds.has(entry.inputUuid)

    if (!recordedInput) {
      const copies = byWords.get(words) ?? []
      copies.push(entry)
      byWords.set(
        words,
        copies,
      )
    }
  }

  const claim = ({
    message,
    copy,
  }: {
    message: TitanMessage
    copy?: ThreadEntry
  }) => {
    if (copy) {
      claimed.add(copy)
      claims.set(
        message,
        copy,
      )
    }
  }

  for (const message of pairable) {
    const recordedLines = byInput.get(message.id) ?? []
    const [
      copy,
      ...otherParts
    ] = recordedLines
    claim({
      message,
      copy,
    })

    for (const part of otherParts) {
      claimed.add(part)
      replaced.add(part)
    }
  }

  const newestFirst = pairable.toReversed()

  for (const message of newestFirst) {
    if (claims.has(message)) {
      continue
    }

    let copy: ThreadEntry | undefined
    let lastPosition = -1

    for (const words of deliveredWords({ message })) {
      const candidates = byWords.get(words)

      if (!candidates) {
        continue
      }

      let last = candidates.at(-1)

      while (last && claimed.has(last)) {
        candidates.pop()
        last = candidates.at(-1)
      }

      const candidate = candidates.findLast(entry => !claimed.has(entry)
        && (entry.at === undefined || entry.at >= message.at))
      const position = candidate === undefined ? -1 : positions.get(candidate) ?? -1

      if (position > lastPosition) {
        copy = candidate
        lastPosition = position
      }
    }

    claim({
      message,
      copy,
    })
  }

  return {
    ownCopies,
    claims,
    replaced,
    claimed,
  }
}

export function titanMessages({
  messages,
  transcript,
  provider,
  boundaries = false,
  titanRole = 'assistant',
  waiting,
  receipts = true,
}: {
  messages: TitanMessage[]
  transcript: ThreadEntry[]
  provider?: string
  boundaries?: boolean
  titanRole?: string
  waiting?: string
  receipts?: boolean
}): ThreadEntry[] {
  transcript = withoutQueuedCopies({
    messages,
    entries: transcript.filter(entry => {
      const visible = boundaries || !quietReply({ entry })

      return visible && !injectedInstructions({
        entry,
        provider,
      })
    }),
  })
  const recorded: ThreadEntry[] = []
  const owned: Owned[] = []
  const rewritten = new Map<ThreadEntry, ThreadEntry>()
  const {
    ownCopies,
    claims,
    replaced,
  } = messageCopies({
    messages,
    transcript,
  })

  for (const message of messages) {
    if (message.removed) {
      recorded.push({
        ...messageEntry({
          message,
          boundaries,
          titanRole,
        }),
        removed: true,
      })
      continue
    }

    const report = !message.toOwner && reportActor({ actor: message.actor })
    const copies = deliveredWords({ message })
    const entry = claims.get(message)

    if (entry) {
      if (report) {
        replaced.add(entry)

        if (boundaries) {
          recorded.push({
            ...entry,
            text: '',
            hidden: true,
          })
        }
      } else {
        const copy: ThreadEntry = {
          ...entry,
          reference: message.id,
          sender: localAgentName({ actor: message.actor }),
          text: messageText({ message }),
        }

        if (message.task) {
          copy.task = message.task
        }

        if (ownerActor({ actor: message.actor })) {
          owned.push({
            message,
            entry: copy,
            copies,
            copy: ownCopies.get(entry),
          })
        }

        rewritten.set(
          entry,
          copy,
        )
      }
    } else if (!report) {
      const entry = messageEntry({
        message,
        boundaries,
        titanRole,
      })
      recorded.push(entry)

      if (entry.role === 'user' && ownerActor({ actor: message.actor }) && !entry.hidden) {
        owned.push({
          message,
          entry,
          copies,
        })
      }
    }
  }

  // A copy found by its words is the newest unclaimed message with those words sent before it, so an older message
  // cannot take a newer one's copy when its own copy is on another page.
  const copyTimes = new Map<TitanMessage, string>()
  const shownCopies = owned
    .filter((item): item is ShownCopy => item.copy !== undefined && !!item.entry.at)
    .toSorted((
      a,
      b,
    ) => b.entry.at.localeCompare(a.entry.at))
  const recordedUnderId = ({
    message,
    entry,
  }: ShownCopy) => entry.inputUuid === message.id

  for (const {
    message,
    entry,
  } of shownCopies.filter(recordedUnderId)) {
    copyTimes.set(
      message,
      entry.at,
    )
  }

  for (const {
    entry,
    copy,
  } of shownCopies.filter(item => !recordedUnderId(item))) {
    const taker = owned.findLast(item => !copyTimes.has(item.message) && item.copies.has(copy)
      && item.message.at <= entry.at)

    if (taker) {
      copyTimes.set(
        taker.message,
        entry.at,
      )
    }
  }

  messageReceipts({
    owned,
    copyTimes,
    waiting,
    inferDelivery: receipts,
  })

  return [
    ...recorded,
    ...transcript.filter(entry => !replaced.has(entry)).map(entry => rewritten.get(entry) ?? entry),
  ]
}

export function messageReceipts({
  owned,
  copyTimes = new Map<TitanMessage, string>(),
  waiting,
  inferDelivery = true,
}: {
  owned: {
    message: TitanMessage
    entry: ThreadEntry
  }[]
  copyTimes?: Map<TitanMessage, string>
  waiting?: string
  inferDelivery?: boolean
}) {
  // Titan takes the owner's messages in order, so one sent before a received message no longer waits; with no
  // recorded time, it shows no receipt.
  let laterReceived = false

  const newestFirst = owned.toReversed().toSorted((
    a,
    b,
  ) => sendOrder({
    first: b.message,
    second: a.message,
  }))

  for (const {
    message,
    entry,
  } of newestFirst) {
    if (!inferDelivery && !message.failure && !message.stopped) {
      continue
    }

    entry.sent = message.at

    if (serverCommandText({ text: message.text })) {
      continue
    }

    entry.receiptRevision = String(message.attempt ?? 0)

    if (message.failure) {
      entry.receipt = 'failed'
      entry.waiting = message.failure
      continue
    }

    if (message.stopped) {
      entry.receipt = 'failed'
      entry.waiting = 'stopped'
      entry.sentAgain = owned.some(item => item.message.text === message.text
        && item.message.at > message.at)
      continue
    }

    const copyTime = copyTimes.get(message)
    const received = message.received ?? copyTime

    if (received) {
      entry.receipt = 'delivered'
      entry.received = received
      laterReceived = true
    } else if (!laterReceived) {
      entry.receipt = 'queued'

      if (waiting) {
        entry.waiting = waiting
      }
    }
  }
}
