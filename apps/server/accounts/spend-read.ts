import { harnessOf } from '#agents/providers.ts'
import { piEntry } from '#agents/pi-transcript.ts'
import { readTranscript } from '#agents/transcript-read.ts'
import { count, object } from '#agents/transcript-usage.ts'

export interface Tokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface SpendCursor {
  identity: string
  pos: number
  message?: {
    id: string
    tokens: Tokens
  }
  total?: Tokens
  model?: string
}

export interface SpendRow {
  at?: string
  model: string
  tokens: Tokens
}

const NONE: Tokens = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
}

const KINDS = Object.keys(NONE) as (keyof Tokens)[]

export const sumTokens = ({ tokens }: { tokens: Tokens }) => KINDS.reduce(
  (
    total,
    kind,
  ) => total + tokens[kind],
  0,
)

const minus = ({
  now,
  before,
}: {
  now: Tokens
  before: Tokens
}): Tokens => Object.fromEntries(KINDS.map(kind => [
  kind,
  Math.max(
    0,
    now[kind] - before[kind],
  ),
])) as unknown as Tokens

function claudeRow({
  record,
  cursor,
}: {
  record: Record<string, unknown>
  cursor: SpendCursor
}): SpendRow | undefined {
  const message = object({ value: record.message })
  const usage = object({ value: message.usage })

  if (record.type !== 'assistant' || typeof message.id !== 'string' || message.model === '<synthetic>' || !Object.keys(usage).length) {
    return undefined
  }

  const tokens: Tokens = {
    input: count({ value: usage.input_tokens }),
    output: count({ value: usage.output_tokens }),
    cacheRead: count({ value: usage.cache_read_input_tokens }),
    cacheWrite: count({ value: usage.cache_creation_input_tokens }),
  }
  const before = cursor.message?.id === message.id ? cursor.message.tokens : NONE
  cursor.message = {
    id: message.id,
    tokens: Object.fromEntries(KINDS.map(kind => [
      kind,
      Math.max(
        tokens[kind],
        before[kind],
      ),
    ])) as unknown as Tokens,
  }

  return {
    at: typeof record.timestamp === 'string' ? record.timestamp : undefined,
    model: typeof message.model === 'string' ? message.model : 'unknown',
    tokens: minus({
      now: tokens,
      before,
    }),
  }
}

function codexRow({
  record,
  cursor,
}: {
  record: Record<string, unknown>
  cursor: SpendCursor
}): SpendRow | undefined {
  const payload = object({ value: record.payload })

  if (record.type === 'turn_context' && typeof payload.model === 'string') {
    cursor.model = payload.model
  }

  if (record.type !== 'event_msg' || payload.type !== 'token_count') {
    return undefined
  }

  const usage = object({ value: object({ value: payload.info }).total_token_usage })

  if (!Object.keys(usage).length) {
    return undefined
  }

  const cached = count({ value: usage.cached_input_tokens })
  const total: Tokens = {
    input: Math.max(
      0,
      count({ value: usage.input_tokens }) - cached,
    ),
    output: count({ value: usage.output_tokens }),
    cacheRead: cached,
    cacheWrite: 0,
  }
  const before = cursor.total ?? NONE
  const restarted = sumTokens({ tokens: total }) < sumTokens({ tokens: before })
  cursor.total = total

  return {
    at: typeof record.timestamp === 'string' ? record.timestamp : undefined,
    model: cursor.model ?? 'unknown',
    tokens: restarted ? total : minus({
      now: total,
      before,
    }),
  }
}

function piRow({ record }: { record: unknown }): SpendRow | undefined {
  const entry = piEntry({ record })
  const message = object({ value: entry?.message })
  const usage = object({ value: message.usage })

  if (!entry || message.role !== 'assistant' || !Object.keys(usage).length) {
    return undefined
  }

  return {
    at: typeof entry.timestamp === 'string' ? entry.timestamp : undefined,
    model: typeof message.model === 'string' ? message.model : 'unknown',
    tokens: {
      input: count({ value: usage.input }),
      output: count({ value: usage.output }),
      cacheRead: count({ value: usage.cacheRead }),
      cacheWrite: count({ value: usage.cacheWrite }),
    },
  }
}

const ROWS = {
  claude: claudeRow,
  codex: codexRow,
  pi: piRow,
  agent: () => undefined,
}

// The MCP server through which agents control the computer.
const COMPUTER_SERVER = 'computer'

function claudeControlsComputer({ record }: { record: Record<string, unknown> }): boolean {
  const { content } = object({ value: record.message })
  const blocks = record.type === 'assistant' && Array.isArray(content) ? content : []

  return blocks.map(block => object({ value: block })).some(({
    type,
    name,
  }) => type === 'tool_use' && String(name).startsWith(`mcp__${COMPUTER_SERVER}__`))
}

function codexControlsComputer({ record }: { record: Record<string, unknown> }): boolean {
  const payload = object({ value: record.payload })
  const item = object({ value: payload.item })

  if (payload.type === 'item_completed' && item.type === 'McpToolCall') {
    return item.server === COMPUTER_SERVER
  }

  // KEEP: Codex sessions begun before its paginated history write this record instead.
  return payload.type === 'mcp_tool_call_end' && object({ value: payload.invocation }).server === COMPUTER_SERVER
}

const CONTROLS_COMPUTER = {
  claude: claudeControlsComputer,
  codex: codexControlsComputer,
  pi: () => false,
  agent: () => false,
}

export interface SpendRead {
  rows: SpendRow[]
  cursor: SpendCursor
  // When the agent last controlled the computer in what was read.
  computerAt?: string
}

const CHUNK_BYTES = 1024 * 1024

function writtenAfter({
  record,
  time,
}: {
  record: unknown
  time: string
}): boolean {
  const { timestamp } = object({ value: record })

  return typeof timestamp === 'string' && Date.parse(timestamp) > Date.parse(time)
}

export function readSpend({
  provider,
  path,
  cursor,
  until,
}: {
  provider: string
  path: string
  cursor?: SpendCursor
  // Reading stops before the first record written after this time.
  until?: string
}): SpendRead | undefined {
  const harness = harnessOf({ provider })
  const row = ROWS[harness]
  const controlsComputer = CONTROLS_COMPUTER[harness]
  const rows: SpendRow[] = []
  let next: SpendCursor | undefined
  let computerAt: string | undefined

  for (;;) {
    const tail = readTranscript({
      cursor: {
        source: path,
        identity: next?.identity ?? cursor?.identity ?? '',
        pos: next?.pos ?? cursor?.pos ?? 0,
      },
      maxBytes: CHUNK_BYTES,
    })

    if (!tail) {
      return next && {
        rows,
        cursor: next,
        computerAt,
      }
    }

    next ??= tail.reset || !cursor ? {
      identity: tail.identity,
      pos: 0,
    } : {
      ...cursor,
      identity: tail.identity,
    }

    for (const {
      pos,
      record,
    } of tail.lines) {
      if (until !== undefined && writtenAfter({
        record,
        time: until,
      })) {
        next.pos = pos

        return {
          rows,
          cursor: next,
          computerAt,
        }
      }

      const fields = object({ value: record })

      if (typeof fields.timestamp === 'string' && controlsComputer({ record: fields })) {
        computerAt = fields.timestamp
      }

      const found = row({
        record: fields,
        cursor: next,
      })

      if (found && sumTokens({ tokens: found.tokens })) {
        rows.push(found)
      }
    }

    const done = tail.end === next.pos || tail.end >= tail.size
    next.pos = tail.end

    if (done) {
      return {
        rows,
        cursor: next,
        computerAt,
      }
    }
  }
}
