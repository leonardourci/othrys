import { harnessOf } from '#workers/providers.ts'
import { piEntry } from '#workers/pi.ts'
import { readTranscript } from '#workers/transcript-read.ts'
import { count, object } from '#workers/transcript-usage.ts'

export interface Tokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

// Where a transcript was read up to, with what a resumed read needs to count nothing twice.
export interface SpendCursor {
  identity: string
  pos: number
  // Claude repeats a message's usage on each of its content blocks.
  message?: {
    id: string
    tokens: Tokens
  }
  // Codex reports cumulative totals and names the model once per turn.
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

const sum = ({ tokens }: { tokens: Tokens }) => KINDS.reduce(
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
  // A smaller total starts a new count, as after Codex restarted its session.
  const restarted = sum({ tokens: total }) < sum({ tokens: before })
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
}

// The tokens a transcript spent since the cursor; undefined when the file cannot be read.
const CHUNK_BYTES = 8 * 1024 * 1024

export function readSpend({
  provider,
  path,
  cursor,
}: {
  provider: string
  path: string
  cursor?: SpendCursor
}): {
  rows: SpendRow[]
  cursor: SpendCursor
} | undefined {
  const row = ROWS[harnessOf({ provider })]
  const rows: SpendRow[] = []
  let next: SpendCursor | undefined

  // A first read of a long transcript goes in chunks, so it never holds the whole file in memory.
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
      }
    }

    next ??= tail.reset || !cursor ? {
      identity: tail.identity,
      pos: 0,
    } : {
      ...cursor,
      identity: tail.identity,
    }

    for (const { record } of tail.lines) {
      const found = row({
        record: object({ value: record }),
        cursor: next,
      })

      if (found && sum({ tokens: found.tokens })) {
        rows.push(found)
      }
    }

    const done = tail.end === next.pos || tail.end >= tail.size
    next.pos = tail.end

    if (done) {
      return {
        rows,
        cursor: next,
      }
    }
  }
}
