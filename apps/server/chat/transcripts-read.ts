import { withNightMilestones, nightMilestoneMessages } from '#hypnos/chat-milestones.ts'
import type { SavedNote } from './note-reference.ts'
import { nativeHome } from '#store/native-home.ts'
import { knownProvider } from '#agents/providers.ts'
import { taskSessions } from '#workers/session-history.ts'
import type { EventSelection } from '#store/event-index.ts'
import { readEvents } from '#store/event-log.ts'
import { TITAN_ACTOR, localAgentName } from '#titan/actors.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { messageReference } from './message-reference.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { TitanEvent, TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import type { AgentConfig, AgentRef, ReplyState } from '#workers/model.ts'
import { redact, redactFragments } from '#oracle/text.ts'
import { readTranscriptRecord } from '#agents/transcripts.ts'
import { readTranscript } from '#agents/transcript-read.ts'
import { availableChatRows, nativeSources, nativeWindow } from './native-window.ts'
import { readChat } from './log-read.ts'
import { chatRow, chatRowsReady, lineBeforeSource, newestLogSource, readLogRows, readLogRowsBefore } from './log-rows.ts'
import type { TranscriptRecord } from '#agents/provider.ts'
import { HOST_LABEL, replyRoute, type ReplyRoute } from '#messages/reply-route.ts'
import { traces } from '#preferences/view.ts'
import { taskReceipt } from './transcripts-task.ts'
import { cardSessionId } from '#workers/session-attachments.ts'
import { movedHistory } from '#tasks/move-history.ts'
import { callOf, shortened, type ActionRead, type ToolCall } from './calls.ts'
import { readAction } from './transcript-calls.ts'
import { effectiveView } from '#settings/store.ts'
import { isManagedTask } from '#tasks/select.ts'
import type { TurnActions } from './conversation.ts'
import type { TurnTiming } from './chat-messages.ts'
import { sendOrder, threadEntryOrder } from './thread-order.ts'
import { messageEntry, messageText, ownMessage, titanMessages, withoutQueuedCopies } from './chat-messages.ts'
import { MESSAGE_WINDOW, messageIndex, windowMessages } from './message-index.ts'
import { deliveredInputs, replyEchoes } from '#messages/task-messages.ts'
import type { TitanMessage } from '#titan/model.ts'
import { removedFromQueue } from '#messages/queue/order.ts'

export interface ThreadEntry {
  sender?: string
  targetAgent?: AgentConfig
  offset?: number
  final?: boolean
  block?: number
  reference?: string
  id: string
  hidden?: boolean
  continued?: boolean
  role: string
  // divider: a conversation milestone drawn as a line across the chat.
  kind: 'message' | 'tool' | 'thinking' | 'divider'
  text: string
  commit?: string
  at?: string
  session?: string
  streaming?: boolean
  receipt?: ReplyState
  receiptRevision?: string
  // When the owner sent it; the transcript's at is when the agent read it.
  sent?: string
  // When the agent's harness confirmed it took this message.
  received?: string
  // Why a queued message still waits, when Othrys knows.
  waiting?: string
  // A stopped message the owner already sent again.
  sentAgain?: boolean
  removed?: boolean
  delivery?: {
    agent?: {
      state: ReplyState
      detail?: string
      received?: string
    }
    titan: {
      state: ReplyState
      detail?: string
      received?: string
    }
  }
  task?: string
  // Pairs a tool call with its result.
  call?: string
  initial?: boolean
  // Othrys wrote this user input, such as a worker's start prompt.
  othrys?: boolean
  inputUuid?: string
  replyId?: string
  messageId?: string
  part?: number
  collapsed?: boolean
  output?: string
  summary?: ToolCall
  results?: string[]
}
export interface ThreadPage {
  notes?: Record<string, SavedNote>
  card: string
  logged?: boolean
  session?: string
  epoch?: string
  stream?: string
  version?: number
  entries: ThreadEntry[]
  conversation?: {
    through: number
    entries: ThreadEntry[]
    folds: Record<string, TurnActions>
    timings: Record<string, TurnTiming>
    trailing: Record<string, ThreadEntry[]>
  }
  unavailable?: string
  currentTurn?: {
    at: string
    owner: boolean
  }
  actions?: TitanEvent[]
  older?: string
  messages?: TitanMessage[]
  route: boolean
  via?: string
  routeKind?: ReplyRoute['kind']
  noRoute?: string
  watching: 'unknown'
}
const MAX_BYTES = 10 * 1024 * 1024
const TARGET_PAGE_BYTES = 192 * 1024
const WHOLE_TURN_BYTES = 512 * 1024
const ESTIMATED_TOOL_ROW_BYTES = 400
const ESTIMATED_RESULT_ID_BYTES = 100

function estimatedWireBytes({ entry }: { entry: ThreadEntry }): number {
  if (entry.kind !== 'tool') {
    return Buffer.byteLength(JSON.stringify(entry))
  }

  if (entry.part) {
    return 0
  }

  return entry.role === 'tool' && entry.call
    ? ESTIMATED_RESULT_ID_BYTES
    : ESTIMATED_TOOL_ROW_BYTES
}

export const threadToolCallKey = ({ entry }: { entry: ThreadEntry }) => JSON.stringify([
  entry.session,
  entry.call,
])

function pageBoundaries({ items }: { items: ThreadEntry[] }): boolean[] {
  const resultEnds = new Map<string, number>()

  items.forEach((
    entry,
    index,
  ) => {
    if (entry.kind === 'tool' && entry.role === 'tool' && entry.call) {
      resultEnds.set(
        threadToolCallKey({ entry }),
        index,
      )
    }
  })

  let pairedThrough = -1

  return items.map((
    entry,
    index,
  ) => {
    const boundary = index > pairedThrough && !entry.part && entry.role !== 'tool'

    if (entry.kind === 'tool' && entry.role !== 'tool' && entry.call) {
      pairedThrough = Math.max(
        pairedThrough,
        resultEnds.get(threadToolCallKey({ entry })) ?? -1,
      )
    }

    return boundary
  })
}

function pageCut({ items }: { items: ThreadEntry[] }): {
  start?: number
  ready: boolean
} {
  const boundaries = pageBoundaries({ items })
  let bytes = 0
  let start: number | undefined
  let newestTurn: number | undefined
  let wholeMessage: number | undefined

  for (let index = items.length - 1; index >= 0; index--) {
    const entry = items[index]
    bytes += estimatedWireBytes({ entry })

    if (!boundaries[index]) {
      continue
    }

    if (bytes <= TARGET_PAGE_BYTES || wholeMessage === undefined) {
      wholeMessage = index
    }

    if (newestTurn === undefined && bytes > WHOLE_TURN_BYTES) {
      return {
        start: wholeMessage,
        ready: true,
      }
    }

    if (ownMessage({ entry })) {
      newestTurn ??= index

      if (bytes <= TARGET_PAGE_BYTES) {
        start = index
      }
    }
  }

  return {
    start: start ?? newestTurn ?? wholeMessage,
    ready: newestTurn !== undefined && bytes >= TARGET_PAGE_BYTES,
  }
}

function nativePageReady({ items }: { items: ThreadEntry[] }): boolean {
  const cut = pageCut({ items })

  if (!cut.ready || cut.start === undefined) {
    return false
  }

  const calls = new Set(items.flatMap(entry => {
    if (entry.kind !== 'tool' || entry.role === 'tool' || !entry.call) {
      return []
    }

    return [threadToolCallKey({ entry })]
  }))

  return !items.slice(cut.start).some(entry => entry.kind === 'tool'
    && entry.role === 'tool' && entry.call && !calls.has(threadToolCallKey({ entry })))
}

const MAX_TEXT = 1000

const replyEntryId = ({ reply }: { reply: string }) => `reply:${reply}`

export const splitEntry = ({ entry }: { entry: ThreadEntry }): ThreadEntry[] => {
  const fromPart = (entry.part ?? 0) > 0
  const continued = entry.continued === true || fromPart || entry.role.endsWith(' · continued')
  // Transport parts were redacted before their offsets were assigned.
  const text = entry.messageId ? entry.text : redact({ text: entry.text })

  if (text.length <= MAX_TEXT) {
    return [
      {
        ...entry,
        role: entry.role.replace(
          / · continued$/,
          '',
        ),
        continued,
        text,
      },
    ]
  }

  const parts: ThreadEntry[] = []

  for (let start = 0; start < text.length;) {
    let end = Math.min(
      start + MAX_TEXT,
      text.length,
    )
    const last = text.charCodeAt(end - 1)

    if (end < text.length && last >= 0xd800 && last <= 0xdbff) {
      end--
    }

    parts.push({
      ...entry,
      id: `${entry.id}.${start}`,
      messageId: entry.messageId ?? entry.id,
      part: (entry.part ?? 0) + start,
      text: text.slice(
        start,
        end,
      ),
      role: entry.role.replace(
        / · continued$/,
        '',
      ),
      continued: start > 0 || continued,
    })
    start = end
  }

  return parts
}

interface EntryOptions {
  path?: string
  offset: number
  end?: number
  tools?: boolean
  thinking?: boolean
  boundaries?: boolean
  session?: string
}

export function recordEntries({
  record,
  ...options
}: EntryOptions & { record: unknown }): ThreadEntry[] {
  return transcriptEntries({
    parsed: readTranscriptRecord({
      record,
      source: options.path ? {
        path: options.path,
        offset: options.offset,
        nextLineStart: options.end,
      } : undefined,
    }),
    ...options,
  })
}

export function showsKind({
  kind,
  tools,
  thinking,
}: {
  kind: ThreadEntry['kind']
  tools: boolean
  thinking: boolean
}): boolean {
  const hiddenTool = kind === 'tool' && !tools
  const hiddenThinking = kind === 'thinking' && !thinking

  return !hiddenTool && !hiddenThinking
}

function transcriptEntries({
  parsed,
  offset,
  tools = true,
  thinking = true,
  boundaries = false,
  session,
}: EntryOptions & { parsed: TranscriptRecord }): ThreadEntry[] {
  const messages = parsed.messages.filter(message => boundaries || !message.internal)
  const fragments = messages.some(message => message.messageId !== undefined)
    ? redactFragments({ fragments: messages.map(message => message.text) })
    : messages.map(message => message.text)
  let part = 0
  const entries: ThreadEntry[] = messages.map((
    message,
    index,
  ) => {
    const entry: ThreadEntry = {
      id: message.id ?? `${offset}:m${index}`,
      offset,
      kind: 'message',
      role: parsed.role,
      text: fragments[index],
      messageId: message.messageId,
      part: message.messageId ? part : undefined,
      at: message.at,
      hidden: message.internal,
      final: parsed.final,
      block: message.block,
    }

    part += entry.text.length

    if (message.othrys) {
      entry.othrys = true
    }

    if (parsed.inputUuid) {
      entry.inputUuid = parsed.inputUuid
    }

    return entry
  })

  const summaries = new Map(parsed.calls.map(call => [
    call.id,
    callOf(call),
  ]))

  for (const trace of parsed.traces) {
    if (!showsKind({
      kind: trace.kind,
      tools,
      thinking,
    })) {
      continue
    }

    const entry: ThreadEntry = {
      id: trace.id ?? `${offset}:t${trace.index}`,
      offset,
      block: trace.index,
      kind: trace.kind,
      role: trace.role,
      at: parsed.at,
      text: trace.text,
    }

    if (trace.call !== undefined) {
      entry.call = trace.call
      entry.summary = summaries.get(trace.call)
    }

    entries.push(entry)
  }

  return entries.sort((
    a,
    b,
  ) => (a.block ?? 0) - (b.block ?? 0)).flatMap(entry => splitEntry({
    entry: {
      ...entry,
      id: session ? `${session}:${entry.id}` : entry.id,
      messageId: entry.messageId && session ? `${session}:${entry.messageId}` : entry.messageId,
      session,
    },
  }))
}

export function threadPath({ card }: { card: Pick<Card, 'agent'> }): string | undefined {
  const path = card.agent?.transcriptPath

  return path && isAbsolute(path) && path.endsWith('.jsonl') && (card.agent!.provider === 'claude' || knownProvider({ name: card.agent!.provider })) ? path : undefined
}

export type SessionEntry = ThreadEntry & {
  reference: string
  session: string
}
interface TitanSession {
  session: string
  agent: AgentRef
}

// Every session Titan has been configured with, oldest first; the card holds the current
// session's latest agent.
function titanSessions({ state }: { state: TitanState }): TitanSession[] {
  const titan = state.cards[TITAN_CARD]
  const current = titan && cardSessionId({ card: titan })
  const ids = [...state.titanSessions ?? []]

  if (current && !ids.includes(current)) {
    ids.push(current)
  }

  return ids.flatMap(session => {
    const agent = session === current ? titan!.agent : state.sessions?.[session]?.agent

    return agent && !agent.agentId ? [
      {
        session,
        agent,
      },
    ] : []
  })
}

export interface LatestMessage {
  role: 'user' | 'assistant'
  text: string
  at?: string
}
const LATEST_TEXT = 280
const LATEST_WINDOW = 64 * 1024

// Only agent-authored text can become a card update.
function lastMessage({ lines }: { lines: string[] }): LatestMessage | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    let record: unknown

    try {
      record = JSON.parse(lines[i]!)
    } catch {
      continue
    }

    const parsed = readTranscriptRecord({ record })
    const messages = parsed.messages.filter(message => !message.internal)

    if (!messages.length || parsed.role !== 'assistant') {
      continue
    }

    const text = redact({ text: messages.map(m => m.text).join(' ') }).replace(
      /\s+/g,
      ' ',
    )
      .trim()

    return {
      role: 'assistant',
      text: shortened({
        text,
        max: LATEST_TEXT,
      }),
      ...(messages[0]!.at ? { at: messages[0]!.at } : {}),
    }
  }

  return null
}

// A transcript's last message and how far it was read: size is the end of its last
// complete line, so a later read of the same file parses only what was appended.
export interface LatestRead extends ActionRead {
  message: LatestMessage | null
  path: string
  ino: number
  size: number
}

// Given the previous read of the same, grown file, parses only the complete lines
// appended since and keeps the previous message when they hold none. Otherwise reads
// back from the end: a window of tool output doubles until a message turns up or
// MAX_BYTES is read. message is null when the file holds no message or is unreadable.
export function latestMessage({
  path,
  prev,
}: {
  path: string
  prev?: LatestRead
}): LatestRead {
  let fd: number | undefined

  try {
    fd = openSync(
      path,
      'r',
    )
    const {
      size,
      ino,
    } = fstatSync(fd)

    // Complete lines from start: the last may still be written.
    const read = ({ start }: { start: number }) => {
      const buf = Buffer.alloc(size - start)
      readSync(
        fd!,
        buf,
        0,
        buf.length,
        start,
      )
      const end = buf.lastIndexOf(10) + 1

      return {
        lines: buf.toString(
          'utf8',
          0,
          end,
        ).split('\n')
          .slice(
            0,
            -1,
          ),
        size: start + end,
      }
    }

    const grown = prev?.path === path && prev.ino === ino && prev.size <= size

    if (prev && grown && size - prev.size <= MAX_BYTES) {
      const {
        lines,
        size: end,
      } = read({ start: prev.size })

      return {
        message: lastMessage({ lines }) ?? prev.message,
        ...readAction({
          lines,
          prev,
        }),
        path,
        ino,
        size: end,
      }
    }

    for (let window = LATEST_WINDOW; ; window *= 2) {
      const start = Math.max(
        0,
        size - Math.min(
          window,
          MAX_BYTES,
        ),
      )
      const {
        lines,
        size: end,
      } = read({ start })
      // The first line may be cut by the window.
      const whole = lines.slice(start ? 1 : 0)
      const message = lastMessage({ lines: whole })

      if (message || !start || window >= MAX_BYTES) {
        return {
          message,
          ...readAction({ lines: whole }),
          path,
          ino,
          size: end,
        }
      }
    }
  } catch {
    return {
      message: null,
      action: null,
      answered: [],
      open: false,
      path,
      ino: 0,
      size: 0,
    }
  } finally {
    if (fd !== undefined) {
      closeSync(fd)
    }
  }
}

// A cursor carries each sources position, so paging cannot skip transcript
// chunks when reply receipts also fill the latest page.
export const THREAD_CURSOR = /^n(?:(\d+)\.)?(\d+:\d+|L\d+)?;r(\d+:\d+)?(?:;m([\w%.!~*'()-]+))?$/
type LoggedMessage = TitanEvent

// A moved task's owner replies stay in each Titan it passed through. They are numbered in
// order across those Titans, so the reply cursor stays one increasing number; a task that
// never moved keeps its seqs.
function threadEvents({
  titanId,
  card,
}: {
  titanId: string
  card: Card
}): LoggedMessage[] {
  const history = movedHistory({
    titanId,
    task: card.id,
    types: ['card.replied'],
    matches: ({ event }) => event.type === 'card.replied' && Boolean(event.data.text)
      && event.cardId === card.id,
  })

  const moved = history.some(entry => entry.titan !== titanId)
  const leftQueue = new Map(card.replies?.filter(reply => reply.sentAt)
    .map(reply => [
      reply.id,
      reply,
    ]))

  const sentAs = ({ event }: { event: TitanEvent }) => ({
    at: event.at,
    sentSeq: event.type === 'card.replied' ? leftQueue.get(event.data.reply)?.sentSeq : undefined,
  })

  return history.reverse().map((
    { event },
    index,
  ) => {
    const numbered = {
      ...event,
      seq: moved ? index + 1 : event.seq,
    }

    if (numbered.type !== 'card.replied') {
      return numbered
    }

    const sent = leftQueue.get(numbered.data.reply)

    if (!sent?.sentAt) {
      return numbered
    }

    return {
      ...numbered,
      at: sent.sentAt,
      data: {
        ...numbered.data,
        text: sent.text,
      },
    }
  })
    .sort((
      first,
      second,
    ) => sendOrder({
      first: sentAs({ event: first }),
      second: sentAs({ event: second }),
    }))
}

export function threadAction({
  event,
  state,
}: {
  event: TitanEvent
  state: TitanState
}): boolean {
  const task = state.cards[event.cardId]

  return event.actor === TITAN_ACTOR && event.type !== 'titan.message'
    && task !== undefined && !isManagedTask({ card: task })
}

type Candidate = {
  item: ThreadEntry
  native?: string
  reply?: string
  message?: string
}

// Earlier sessions use stable cursor indexes so a harness switch preserves pagination.
type ThreadSource = {
  session?: string
  path?: string
  index?: number
  agent?: Card['agent']
}

export function threadSources({
  titanId,
  state,
  card,
  selectedSession,
}: {
  titanId: string
  state: TitanState
  card: Card
  selectedSession?: boolean
}): ThreadSource[] {
  const session = cardSessionId({ card })
  const titan = state.cards[TITAN_CARD]
  const current = card.id === TITAN_CARD
    && session === (titan && cardSessionId({ card: titan }))

  const task = card.id !== TITAN_CARD && !selectedSession

  if (task) {
    const members = [
      ...taskSessions({
        titanId,
        ids: new Set([card.id]),
      }),
    ]
    const previous = members.filter(id => id !== session)

    return [
      {
        session,
        path: threadPath({ card }),
        agent: card.agent,
      },
      ...previous.map(id => ({
        session: id,
        path: threadPath({ card: { agent: state.sessions?.[id]?.agent } }),
        index: members.indexOf(id),
        agent: state.sessions?.[id]?.agent,
      })).reverse(),
    ]
  }

  if (!current) {
    return [
      {
        session,
        path: threadPath({ card }),
        agent: card.agent,
      },
    ]
  }

  const earlier = titanSessions({ state }).filter(item => item.session !== session)

  return [
    {
      session,
      path: threadPath({ card }),
    },
    ...earlier.map(item => ({
      session: item.session,
      path: threadPath({ card: { agent: item.agent } }),
      // Only the current session can be missing from titanSessions, and earlier leaves it out.
      index: state.titanSessions!.indexOf(item.session),
    })).reverse(),
  ]
}

// The entries of one transcript before cursor, read back from its end in doubling windows
// until wanted entries turn up, the file starts or MAX_BYTES is read. start is where the read
// stopped, 0 at the start of the file.
function readNative({
  path,
  session,
  cursor,
  enough,
  tools,
  thinking,
  boundaries,
  excludedAt,
}: {
  path: string
  session?: string
  cursor?: string
  enough({ found }: { found: Candidate[] }): boolean
  tools: boolean
  thinking: boolean
  boundaries: boolean
  excludedAt: string[]
}): {
  found: Candidate[]
  start: number
} {
  let fd: number | undefined

  try {
    fd = openSync(
      path,
      'r',
    )
    const stat = fstatSync(fd)

    if (!stat.isFile()) {
      throw new Error('not a regular file')
    }

    const [
      offsetText,
      itemText,
    ] = (cursor ?? `${stat.size}`).split(':')
    const beforeOffset = Number(offsetText)
    const beforeItem = itemText === undefined ? undefined : Number(itemText)
    let end = Math.min(
      beforeOffset,
      stat.size,
    )

    // Include the record containing a chunk cursor, then exclude chunks at or
    // after that ordinal below. A single read stays within the 10 MB window.
    if (beforeItem !== undefined) {
      const tail = Buffer.alloc(Math.min(
        MAX_BYTES,
        stat.size - end,
      ))
      readSync(
        fd,
        tail,
        0,
        tail.length,
        end,
      )
      const newline = tail.indexOf(10)
      end += newline < 0 ? tail.length : newline + 1
    }

    let start = end, parsed = end
    let found: Candidate[] = []

    // Each doubling parses only the bytes before the lines already parsed.
    for (let size = 64 * 1024; ; size *= 2) {
      start = Math.max(
        0,
        end - Math.min(
          size,
          MAX_BYTES,
        ),
      )
      const buf = Buffer.alloc(parsed - start)
      readSync(
        fd,
        buf,
        0,
        buf.length,
        start,
      )
      const first = start ? buf.indexOf(10) + 1 : 0
      const window: Candidate[] = []
      let position = first

      while (position >= 0 && position < buf.length) {
        const newline = buf.indexOf(
          10,
          position,
        )

        if (newline < 0) {
          break
        }

        try {
          const offset = start + position
          const record = JSON.parse(buf.subarray(
            position,
            newline,
          ).toString())

          const decoded = readTranscriptRecord({
            record,
            source: {
              path,
              offset,
              nextLineStart: start + newline + 1,
              openFile: {
                descriptor: fd,
                stat,
              },
            },
          })

          if (beforeItem !== undefined && offset === beforeOffset && decoded.at !== undefined) {
            excludedAt.push(decoded.at)
          }

          // Hidden traces must not use up the conversation page.
          transcriptEntries({
            parsed: decoded,
            offset,
            tools,
            thinking,
            boundaries,
            session,
          }).forEach((
            item,
            index,
          ) => {
            if (
              beforeItem === undefined
              || offset < beforeOffset
              || (offset === beforeOffset && index < beforeItem)
            ) {
              const entry: ThreadEntry = {
                ...item,
                reference: session ? messageReference({
                  session,
                  id: item.id,
                  messageId: item.messageId,
                }) : undefined,
              }

              window.push({
                native: `${offset}:${index}`,
                item: entry,
              })
            }
          })
        } catch { /* Unsupported or incomplete records are not messages. */ }

        position = newline + 1
      }

      found = window.concat(found)

      if (first || !start) {
        parsed = start + first
      }

      if (!start || enough({ found }) || size >= MAX_BYTES) {
        break
      }
    }

    return {
      found,
      start,
    }
  } finally {
    if (fd !== undefined) {
      closeSync(fd)
    }
  }
}

const GAP_BYTES = 256 * 1024

function logPage({
  titanId,
  card,
  cursor,
  enough,
}: {
  titanId: string
  card: Card
  cursor?: number
  enough({ found }: { found: ThreadEntry[] }): boolean
}): {
  candidates: Candidate[]
  older?: number
} | undefined {
  let gap: Candidate[] = []

  const path = threadPath({ card })

  if (cursor === undefined && path && existsSync(path)) {
    const newest = newestLogSource({ titanId })

    if (newest?.session === undefined || newest.offset === undefined) {
      return undefined
    }

    const session = cardSessionId({ card })

    if (session) {
      gap = transcriptRowsFrom({
        path,
        session,
        from: session === newest.session ? newest : undefined,
      })
    }
  }

  const rows = readLogRows({
    titanId,
    before: cursor,
    enough: ({ found }) => enough({
      found: [
        ...found,
        ...gap.filter(candidate => !found.some(item => item.id === candidate.item.id))
          .map(candidate => candidate.item),
      ],
    }),
  })

  if (cursor === undefined && !rows.found.length) {
    return undefined
  }

  const known = new Set(rows.found.map(row => row.item.id))
  const beyond = gap.filter(candidate => !known.has(candidate.item.id))
  const top = (rows.found.at(-1)?.line ?? 0) + 1

  return {
    candidates: [
      ...rows.found.map(row => ({
        item: row.item,
        native: `L${row.line}`,
      })),
      ...beyond.map(candidate => ({
        ...candidate,
        native: `L${top}`,
      })),
    ],
    older: rows.older,
  }
}

export function transcriptRowsFrom({
  path,
  session,
  from,
}: {
  path: string
  session: string
  from?: Pick<ThreadEntry, 'offset' | 'block'>
}): Candidate[] {
  const found: Candidate[] = []
  let position = from?.offset ?? 0
  let through: number | undefined

  while (through === undefined || position < through) {
    const read = readTranscript({
      cursor: {
        source: path,
        identity: '',
        pos: position,
      },
      through,
      maxBytes: GAP_BYTES,
    })

    if (!read) {
      break
    }

    if (through === undefined) {
      through = read.size
    }

    if (read.reset) {
      from = undefined
      found.length = 0
      position = 0
    }

    if (read.end === position) {
      break
    }

    for (const line of read.lines) {
      for (const item of transcriptEntries({
        parsed: readTranscriptRecord({
          record: line.record,
          source: {
            path,
            offset: line.pos,
            nextLineStart: line.end,
          },
        }),
        offset: line.pos,
        tools: true,
        thinking: false,
        boundaries: true,
        session,
      })) {
        const after = from === undefined || (item.offset ?? 0) > (from.offset ?? 0)
          || (item.offset === from.offset && (item.block ?? 0) > (from.block ?? 0))

        if (after) {
          found.push({
            item: {
              ...item,
              reference: messageReference({
                session,
                id: item.id,
                messageId: item.messageId,
              }),
            },
          })
        }
      }
    }

    position = read.end
  }

  return found
}

type ReadEvents = ({ ...selection }: EventSelection & { atOrAfter: string }) => TitanEvent[]

type ThreadRead = {
  titanId: string
  state: TitanState
  card: Card
  before?: string
  selectedSession?: boolean
  allTraces?: boolean
  thinkingFrom?: string | null
  savedEvents?: ReadEvents
  fromTranscript?: boolean
}

// A conversation page from the task's transcript and saved events, with a log line for how long the read took.
export function readThread({
  titanId,
  state,
  card,
  before,
  selectedSession,
  allTraces,
  thinkingFrom,
  savedEvents,
  fromTranscript,
}: ThreadRead): ThreadPage {
  const started = performance.now()
  const page = readThreadPage({
    titanId,
    state,
    card,
    before,
    selectedSession,
    allTraces,
    thinkingFrom,
    savedEvents,
    fromTranscript,
  })
  log({
    operation: 'history.read',
    name: before === undefined ? 'latest' : 'older',
    titanId,
    taskId: card.id,
    count: page.entries.length,
    ms: performance.now() - started,
  })

  return page
}

function readThreadPage(
  {
    titanId,
    state,
    card,
    before,
    selectedSession,
    allTraces,
    thinkingFrom,
    savedEvents,
    fromTranscript,
  }: ThreadRead,
): ThreadPage {
  const found = replyRoute({ card })
  const session = cardSessionId({ card })
  const result: ThreadPage = {
    card: card.id,
    ...(session ? { session } : {}),
    entries: [],
    route: 'route' in found,
    ...('route' in found ? {
      via: HOST_LABEL[found.route.kind],
      routeKind: found.route.kind,
    } : { noRoute: found.reason }),
    watching: 'unknown',
  }
  const match = before === undefined ? null : THREAD_CURSOR.exec(before)
  const sourceCursor = match?.[1] === undefined ? undefined : Number(match[1])
  const nativeCursor = match?.[2], replyCursor = match?.[3]
  const excludedAt: string[] = []
  let candidates: Candidate[] = []
  let earlierNative = false, emptyNativeCursor: string | undefined
  const selected = traces({
    view: effectiveView({ state }),
    card: card.id,
  })
  const tools = allTraces || card.id === TITAN_CARD || selected.tools
  const thinking = allTraces || selected.thinking
  const logReadable = card.id === TITAN_CARD && !savedEvents && !selectedSession && !fromTranscript
  const logCursor = nativeCursor?.startsWith('L') ? Number(nativeCursor.slice(1)) : undefined

  const logRequested = logReadable && (before === undefined || logCursor !== undefined)

  if (logRequested && chatRowsReady({ titanId })) {
    const logged = readChat({
      titanId,
      before: logCursor,
    })
    const index = messageIndex({ state })
    const loggedMessages = new Set<string>()
    result.logged = true

    const current = new Map((state.titanMessages ?? []).map(message => [
      message.id,
      message,
    ]))

    result.entries = withoutQueuedCopies({
      messages: state.titanMessages ?? [],
      entries: logged.lines.map(line => {
        const row = chatRow({ line })
        const position = index.positions.get(line.id)
        const message = position === undefined
          ? undefined
          : current.get(line.id) ?? index.oldestFirst[position]

        if (!message) {
          return row
        }

        loggedMessages.add(message.id)

        return {
          ...row,
          ...messageEntry({
            message,
            boundaries: true,
          }),
          text: message.queued ? messageText({ message }) : row.text,
        }
      }),
    })

    const nightMarkers = nightMilestoneMessages({
      messages: index.oldestFirst,
      titanId,
    })
    const nightMarkerIds = new Set(nightMarkers.map(message => message.id))
    const firstAt = logged.lines.find(line => !nightMarkerIds.has(line.id))?.at
    const nextAt = logCursor === undefined ? undefined : readChat({
      titanId,
      after: logCursor - 1,
      limit: 1,
    }).lines.find(line => !nightMarkerIds.has(line.id))?.at

    if (thinking) {
      let from: number | undefined

      if (logged.older !== undefined && firstAt !== undefined && thinkingFrom !== null) {
        from = Math.min(
          Date.parse(firstAt),
          Date.parse(thinkingFrom ?? firstAt),
        )
      }

      const thoughts = availableChatRows({
        titanId,
        sources: nativeSources({
          titanId,
          state,
          card: TITAN_CARD,
        }),
        read: ({ source }) => nativeWindow({
          sources: [source],
          from,
          to: nextAt === undefined ? undefined : Date.parse(nextAt),
          thinking: true,
        }).entries.filter(entry => entry.kind === 'thinking'),
      })
      result.entries.push(...thoughts)
    }

    result.entries = withNightMilestones({
      entries: result.entries,
      messages: nightMarkers,
      titanId,
      from: firstAt,
      to: nextAt,
      oldest: logged.older === undefined,
      latest: logCursor === undefined,
    })
    result.entries.forEach(entry => loggedMessages.add(entry.id))

    result.messages = index.oldestFirst.filter(message => loggedMessages.has(message.id))
      .map(message => current.get(message.id) ?? message)

    if (logged.older !== undefined) {
      result.older = `nL${logged.older};r`
    }

    result.actions = firstAt === undefined ? [] : readEvents({
      titanId,
      atOrAfter: firstAt,
      atOrBefore: nextAt === undefined ? undefined : new Date(Date.parse(nextAt) - 1).toISOString(),
      actor: TITAN_ACTOR,
    }).filter(event => threadAction({
      event,
      state,
    }))

    return result
  }

  const sources = threadSources({
    titanId,
    state,
    card,
    selectedSession: savedEvents !== undefined || selectedSession,
  })
  const logged = savedEvents ? [] : threadEvents({
    titanId,
    card: state.cards[card.id] ?? card,
  })
  const echoes = replyEchoes({
    card: card.id,
    events: logged,
  })
  const named = sources.findIndex(source => source.index === sourceCursor)
  // A cursor naming a session this thread no longer pages reads no transcript.
  const first = sourceCursor === undefined ? 0 : named < 0 ? sources.length : named

  const canReadLog = logReadable && !thinking
  let loggedRows: ReturnType<typeof logPage> | undefined
  let missingHistory = false

  const firstPage = nativeCursor === undefined && sourceCursor === undefined
  const fromLogStart = canReadLog && firstPage
    && (!sources[0]?.path || !existsSync(sources[0].path))

  const continueLogPage = logCursor !== undefined && logReadable

  if ((continueLogPage || fromLogStart) && chatRowsReady({ titanId })) {
    loggedRows = logPage({
      titanId,
      card,
      cursor: logCursor,
      enough: ({ found }) => nativePageReady({ items: found }),
    })
  } else if (logCursor !== undefined) {
    loggedRows = { candidates: [] }
  }

  if (loggedRows) {
    candidates = loggedRows.candidates
    earlierNative = loggedRows.older !== undefined
  }

  const logReady = canReadLog && chatRowsReady({ titanId })
  const [
    cursorOffset,
    cursorItem,
  ] = nativeCursor?.split(':').map(Number) ?? []
  let logBoundary: number | undefined

  const findLogBoundary = ({
    source,
    position,
  }: {
    source: ThreadSource
    position: number
  }): number | undefined => {
    const resumed = position === first && cursorOffset !== undefined

    if (!logReady || !source.session || (position === 0 && !resumed)) {
      return undefined
    }

    return lineBeforeSource({
      titanId,
      session: source.session,
      offset: resumed ? cursorOffset : Infinity,
      block: resumed ? cursorItem : undefined,
    })
  }

  for (let position = first; !loggedRows && position < sources.length; position++) {
    const source = sources[position]!
    const current = position === 0
    const label = source.index === undefined ? '' : `${source.index}.`

    if (!source.path) {
      missingHistory = true

      if (current) {
        result.unavailable = 'No supported transcript is recorded for this session.'
      }

      logBoundary = findLogBoundary({
        source,
        position,
      })

      if (logBoundary !== undefined) {
        break
      }

      continue
    }

    let read: ReturnType<typeof readNative>

    try {
      read = readNative({
        path: source.path,
        session: source.session,
        cursor: position === first ? nativeCursor : undefined,
        enough: ({ found }) => nativePageReady({
          items: [
            ...found,
            ...candidates,
          ].map(candidate => candidate.item),
        }),
        tools,
        thinking,
        boundaries: card.id === TITAN_CARD,
        excludedAt,
      })
    } catch {
      missingHistory = true

      if (current) {
        result.unavailable = 'The recorded transcript is unavailable.'
      }

      logBoundary = findLogBoundary({
        source,
        position,
      })

      if (logBoundary !== undefined) {
        break
      }

      continue
    }

    let kept = read.found

    if (card.id !== TITAN_CARD) {
      const delivered = deliveredInputs({
        entries: read.found.map(candidate => candidate.item),
        echoes,
        agent: source.agent,
      })
      kept = read.found.filter(candidate => !delivered.has(candidate.item))
    }

    candidates = [
      ...kept.map(candidate => ({
        ...candidate,
        native: `${label}${candidate.native}`,
      })),
      ...candidates,
    ]

    if (read.start > 0) {
      earlierNative = true

      if (!candidates.length) {
        emptyNativeCursor = `${label}${read.start}:0`
      }

      break
    }

    if (pageCut({ items: candidates.map(candidate => candidate.item) }).ready) {
      earlierNative = position + 1 < sources.length

      break
    }
  }

  if (!loggedRows && missingHistory && !earlierNative && logReady) {
    const enough = ({ found }: { found: ThreadEntry[] }) => nativePageReady({
      items: [
        ...found,
        ...candidates.map(candidate => candidate.item),
      ],
    })
    const fallback = logBoundary === undefined ? readLogRowsBefore({
      titanId,
      at: candidates.find(candidate => candidate.native)?.item.at,
      enough,
    }) : readLogRows({
      titanId,
      before: logBoundary,
      enough,
    })

    if (fallback.found.length) {
      candidates = [
        ...fallback.found.map(row => ({
          item: row.item,
          native: `L${row.line}`,
        })),
        ...candidates,
      ]
      earlierNative = fallback.older !== undefined
      delete result.unavailable
    }
  }

  const [
    replySeq,
    replyPart,
  ] = replyCursor?.split(':').map(Number) ?? [
    Infinity,
    Infinity,
  ]
  const seenReplies = new Set<string>()
  const positions = savedEvents ? undefined : nativeHome().references({ titan: titanId })
  const replyBoundary = logged.findIndex(event => event.seq === replySeq)

  const beforeReply = ({
    event,
    position,
    index,
  }: {
    event: TitanEvent
    position: number
    index: number
  }) => {
    if (replyBoundary < 0) {
      return event.seq < replySeq!
    }

    return position < replyBoundary || position === replyBoundary && index < replyPart!
  }

  for (const [
    position,
    e,
  ] of logged.entries()) {
    if (e.seq === replySeq) {
      excludedAt.push(e.at)
    }

    if (e.type !== 'card.replied') {
      continue
    }

    if (e.cardId !== card.id || seenReplies.has(e.data.reply)) {
      continue
    }

    seenReplies.add(e.data.reply)

    const reply = (state.cards[card.id] ?? card).replies?.find(saved => saved.id === e.data.reply)

    const receiptRevision = reply?.updatedSeq === undefined ? undefined : positions?.newestIdAt({
      position: reply.updatedSeq,
    })
    const receipt = taskReceipt({
      card: state.cards[card.id] ?? card,
      reply: e.data.reply,
      titanReceived: state.titanMessages?.find(message => message.id === `task-context:${card.id}:${e.data.reply}`)?.received,
    })
    splitEntry({
      entry: {
        id: replyEntryId({ reply: e.data.reply }),
        reference: replyEntryId({ reply: e.data.reply }),
        replyId: e.data.reply,
        role: 'You',
        sender: localAgentName({ actor: e.actor }),
        kind: 'message',
        text: e.data.text!,
        at: e.at,
        ...(e.sessionId ? { session: e.sessionId } : {}),
        receipt: 'queued',
        removed: removedFromQueue({ reply }),
        receiptRevision,
        ...receipt,
        ...(e.data.reply.startsWith('brief:') ? { initial: true } : {}),
      },
    }).forEach((
      item,
      index,
    ) => {
      if (beforeReply({
        event: e,
        position,
        index,
      })) {
        candidates.push({
          item,
          reply: `${e.seq}:${index}`,
        })
      }
    })
  }

  const messageCursor = match?.[4] === undefined ? undefined : decodeURIComponent(match[4])
  const savedMessages = messageIndex({
    state,
    task: card.id === TITAN_CARD ? undefined : card.id,
  })
  const messageEnd = messageCursor === undefined ? savedMessages?.oldestFirst.length ?? 0
    : savedMessages?.positions.get(messageCursor) ?? 0
  const windowStart = Math.max(
    0,
    messageEnd - MESSAGE_WINDOW,
  )
  const transcript = savedMessages ? candidates.map(candidate => candidate.item) : []
  const originals = new Map((savedMessages ? candidates : []).map(candidate => [
    candidate.item.id,
    candidate,
  ]))

  const readPage = ({ start }: { start: number }) => {
    const messages = savedMessages ? windowMessages({
      index: savedMessages,
      start,
      end: messageEnd,
      transcript,
    }) : []
    const messageIds = new Set(messages.map(message => message.id))
    const rows = savedMessages ? titanMessages({
      messages,
      transcript,
      provider: card.agent?.provider,
      boundaries: card.id === TITAN_CARD,
      titanRole: card.id === TITAN_CARD ? 'assistant' : 'Titan',
      receipts: card.id === TITAN_CARD,
    }).map(item => ({
      ...originals.get(item.id),
      item,
      message: item.reference && messageIds.has(item.reference) ? item.reference : undefined,
    })) : candidates

    rows.sort((
      a,
      b,
    ) => threadEntryOrder({
      first: a.item,
      second: b.item,
    }))
    const cut = pageCut({ items: rows.map(candidate => candidate.item) })

    return {
      messages,
      rows,
      pageStart: cut.ready || earlierNative ? cut.start ?? 0 : 0,
      full: cut.ready,
    }
  }

  const windowPage = readPage({ start: windowStart })
  const firstAt = windowPage.rows[windowPage.pageStart]?.item.at
  const oldestWindowMessage = savedMessages?.oldestFirst[windowStart]
  const startsAfterWindowBoundary = firstAt !== undefined && oldestWindowMessage !== undefined
    && firstAt > oldestWindowMessage.at
  const windowCoversPage = windowPage.full && windowPage.pageStart > 0 && startsAfterWindowBoundary
  const completePage = windowStart === 0 || windowCoversPage ? windowPage : readPage({ start: 0 })
  const {
    messages,
    pageStart,
  } = completePage
  candidates = completePage.rows
  const page = candidates.slice(pageStart)
  const firstMessage = page.find(candidate => candidate.message)?.message
  const shownMessages = new Set(page.flatMap(candidate =>
    candidate.message ? [candidate.message] : []))

  if (card.id === TITAN_CARD) {
    result.messages = messages.filter(message => shownMessages.has(message.id))
  }

  const firstNative = page.find(candidate => candidate.native)?.native
  const firstReply = page.find(candidate => candidate.reply)?.reply
  result.entries = page.filter(candidate => card.id !== TITAN_CARD || !candidate.message)
    .map(candidate => candidate.item)

  if (card.id === TITAN_CARD) {
    const firstAt = page[0]?.item.at
    const beforeAt = excludedAt.toSorted()[0]
    const events = firstAt === undefined ? [] : (savedEvents ?? readEvents)({
      titanId,
      atOrAfter: firstAt,
      atOrBefore: beforeAt,
      actor: TITAN_ACTOR,
    })
    result.actions = events.filter(event => threadAction({
      event,
      state,
    }))
  }

  const oldestMessage = firstMessage ?? messageCursor
  const messagePosition = oldestMessage === undefined ? '' : `;m${encodeURIComponent(oldestMessage)}`
  const carriedSource = sourceCursor === undefined ? '' : `${sourceCursor}.`
  const carried = `${carriedSource}${nativeCursor ?? ''}`

  if (candidates.length > page.length || earlierNative) {
    result.older = `n${firstNative ?? emptyNativeCursor ?? carried};r${firstReply ?? replyCursor ?? ''}${messagePosition}`
  }

  return result
}
