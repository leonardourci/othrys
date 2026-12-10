import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { asRecord } from '#core/command-validation.ts'
import { logDay, oneDecimal } from '#core/log-line.ts'
import { logFiles, MB } from './log-files.ts'

export const PERFORMANCE_WINDOW_MS = 60 * 60 * 1000
export const SLOWEST_LIMIT = 10
export const SLOWEST_MAX = 100
const OPERATIONS_SHOWN = 30
const MEMORY_POINTS = 24
const SLOW_PAGE_WAIT_MS = 5000
const SEND_MEASURES = new Map([
  [
    'page.send-ack',
    'grey bubble',
  ],
  [
    'page.send-turn',
    'waiting badge',
  ],
])
const CHAT_OPEN_MEASURES = new Map([
  [
    'load',
    'page load',
  ],
  [
    'switch',
    'switch to Titan',
  ],
])
// Every line starts with its version and time, so lines outside the window are skipped without parsing them.
const LINE_START = '{"v":1,"at":"'
const ISO_LENGTH = '2026-01-01T00:00:00.000Z'.length

interface Line {
  at: string
  operation: string
  name?: string
  level?: string
  titanId?: string
  taskId?: string
  sessionId?: string
  source?: string
  ms?: number
  rss?: number
  agentRss?: number
  stateBytes?: number
  logBytes?: number
  activeResources?: number
  heapUsed?: number
  cpuPercent?: number
  loopDelayP99Ms?: number
  messageId?: string
  connection?: string
  visibility?: string
  status?: string
  messages?: number
}

type Timed = Line & { ms: number }
type Measured = Timed & { measure: string }

interface Group {
  count: number
  errors: number
  warnings: number
  durations: number[]
}

const number = ({ value }: { value: unknown }) => typeof value === 'number' && Number.isFinite(value) ? value : undefined

const string = ({ value }: { value: unknown }) => typeof value === 'string' ? value : undefined

function readLine({ text }: { text: string }): Line | undefined {
  let value: unknown

  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }

  const record = asRecord({ value })
  const at = string({ value: record?.at })
  const operation = string({ value: record?.operation })

  if (!record || record.v !== 1 || !at || !operation) {
    return undefined
  }

  return {
    at,
    operation,
    name: string({ value: record.name }),
    level: string({ value: record.level }),
    titanId: string({ value: record.titanId }),
    taskId: string({ value: record.taskId }),
    sessionId: string({ value: record.sessionId }),
    source: string({ value: record.source }),
    ms: number({ value: record.ms }),
    rss: number({ value: record.rss }),
    agentRss: Array.isArray(record.agents) ? record.agents.reduce(
      (
        sum,
        agent,
      ) => sum + (number({ value: asRecord({ value: agent })?.rss }) ?? 0),
      0,
    ) : undefined,
    stateBytes: number({ value: record.stateBytes }),
    logBytes: number({ value: record.logBytes }),
    activeResources: number({ value: record.activeResources }),
    heapUsed: number({ value: record.heapUsed }),
    cpuPercent: number({ value: record.cpuPercent }),
    loopDelayP99Ms: number({ value: record.loopDelayP99Ms }),
    messageId: string({ value: record.messageId }),
    connection: string({ value: record.connection }),
    visibility: string({ value: record.visibility }),
    status: string({ value: record.status }),
    messages: number({ value: record.messages }),
  }
}

// The operation and its name when it has one, so `command.cli task create` and `command.cli task show` stay apart.
const label = ({ line }: { line: Line }) => line.name ? `${line.operation} ${line.name}` : line.operation

const megabytes = ({ bytes }: { bytes?: number }) => bytes === undefined
  ? undefined
  : oneDecimal({ value: bytes / MB })

const ascending = ({ values }: { values: number[] }) => values.toSorted((
  a,
  b,
) => a - b)

const upperMedian = ({ sorted }: { sorted: number[] }) => sorted[Math.floor(sorted.length / 2)]

// Percentiles for each measure, and the waits long enough to look at one by one.
function waits({
  lines,
  measures,
  limit,
}: {
  lines: Measured[]
  measures: Map<string, string>
  limit: number
}) {
  const rows = [...measures.values()].flatMap(measure => {
    const durations = lines.filter(line => line.measure === measure).map(line => line.ms)

    if (!durations.length) {
      return []
    }

    const sorted = ascending({ values: durations })
    const ninetiethNearestRank = Math.ceil(sorted.length * 9 / 10)

    return [
      {
        measure,
        count: durations.length,
        p50Ms: upperMedian({ sorted }),
        p90Ms: sorted[ninetiethNearestRank - 1],
        maxMs: sorted.at(-1),
      },
    ]
  })
  const slow = lines.filter(line => line.ms > SLOW_PAGE_WAIT_MS)
    .toSorted((
      a,
      b,
    ) => b.ms - a.ms)
    .slice(
      0,
      limit,
    )

  return {
    rows,
    slow,
  }
}

// At most MEMORY_POINTS samples, keeping the highest memory of each stretch so a spike stays visible.
function memoryPoints({ samples }: { samples: Line[] }) {
  const stretch = Math.ceil(samples.length / MEMORY_POINTS)
  const points: Line[] = []

  for (let start = 0; start < samples.length; start += stretch) {
    const highest = samples.slice(
      start,
      start + stretch,
    ).reduce((
      high,
      sample,
    ) => (sample.rss ?? 0) > (high.rss ?? 0) ? sample : high)
    points.push(highest)
  }

  return points.map(point => ({
    at: point.at,
    rssMB: megabytes({ bytes: point.rss }),
    heapMB: megabytes({ bytes: point.heapUsed }),
    agentsMB: megabytes({ bytes: point.agentRss }),
    stateMB: megabytes({ bytes: point.stateBytes }),
    logsMB: megabytes({ bytes: point.logBytes }),
    activeResources: point.activeResources,
    cpuPercent: point.cpuPercent,
    loopDelayP99Ms: point.loopDelayP99Ms,
  }))
}

// Reads the log lines in the window: each operation's count and its typical and worst duration, memory over time and the slowest actions.
export async function performanceReport({
  titanId,
  since,
  until,
  operation,
  limit,
}: {
  titanId?: string
  since: number
  until: number
  operation?: string
  limit: number
}) {
  const from = new Date(since).toISOString()
  const to = new Date(until).toISOString()
  const firstDay = logDay({ at: from })
  const lastDay = logDay({ at: to })
  const files = logFiles().filter(file => file.day >= firstDay && file.day <= lastDay)
  const groups = new Map<string, Group>()
  const samples: Line[] = []
  // The slowest actions so far, slowest first.
  let slowest: Timed[] = []
  const sends: Measured[] = []
  const chatOpens: Measured[] = []
  let lines = 0

  for (const file of files) {
    const reader = createInterface({
      input: createReadStream(file.path),
      crlfDelay: Infinity,
    })

    for await (const text of reader) {
      const at = text.startsWith(LINE_START) ? text.slice(
        LINE_START.length,
        LINE_START.length + ISO_LENGTH,
      ) : undefined

      if (at !== undefined && (at < from || at > to)) {
        continue
      }

      const line = readLine({ text })
      // Lines without a Titan, such as the process line, belong to every Titan.
      const lineTitan = line?.titanId
      const otherTitan = titanId !== undefined && lineTitan !== undefined && lineTitan !== titanId

      if (!line || line.at < from || line.at > to || otherTitan) {
        continue
      }

      if (line.operation === 'process') {
        samples.push(line)

        continue
      }

      if (line.operation === 'storage' || line.operation === 'agent.memory') {
        if (line.level === 'debug') {
          continue
        }

        const sample = samples.at(-1)

        if (sample) {
          for (const key of [
            'agentRss',
            'stateBytes',
            'logBytes',
          ] as const) {
            if (line[key] !== undefined) {
              sample[key] = line[key]
            }
          }
        }

        continue
      }

      if (operation !== undefined && !line.operation.startsWith(operation)) {
        continue
      }

      lines += 1
      const key = label({ line })
      const group = groups.get(key) ?? {
        count: 0,
        errors: 0,
        warnings: 0,
        durations: [],
      }
      group.count += 1

      if (line.level === 'error') {
        group.errors += 1
      } else if (line.level === 'warn') {
        group.warnings += 1
      }

      const ms = line.ms

      if (ms !== undefined) {
        group.durations.push(ms)

        const measure = SEND_MEASURES.get(line.operation)

        if (measure && line.messageId) {
          sends.push({
            ...line,
            ms,
            measure,
          })
        }

        const opened = line.operation === 'page.chat-open' && line.status
          ? CHAT_OPEN_MEASURES.get(line.status)
          : undefined

        if (opened) {
          chatOpens.push({
            ...line,
            ms,
            measure: opened,
          })
        }

        const room = slowest.length < limit

        // Without room the list holds `limit` entries, so its last one exists.
        if (room || ms > slowest[limit - 1]!.ms) {
          slowest = [
            ...slowest,
            {
              ...line,
              ms,
            },
          ].toSorted((
            a,
            b,
          ) => b.ms - a.ms)
            .slice(
              0,
              limit,
            )
        }
      }

      groups.set(
        key,
        group,
      )
    }
  }

  const operations = [...groups].map(([
    key,
    group,
  ]) => ({
    operation: key,
    count: group.count,
    typicalMs: upperMedian({ sorted: ascending({ values: group.durations }) }),
    worstMs: group.durations.length ? group.durations.reduce((
      worst,
      ms,
    ) => Math.max(
      worst,
      ms,
    )) : undefined,
    totalMs: oneDecimal({
      value: group.durations.reduce(
        (
          sum,
          ms,
        ) => sum + ms,
        0,
      ),
    }),
    errors: group.errors,
    warnings: group.warnings,
  }))
    .toSorted((
      a,
      b,
    ) => b.totalMs - a.totalMs || b.count - a.count)

  const sendWaits = waits({
    lines: sends,
    measures: SEND_MEASURES,
    limit,
  })
  const openWaits = waits({
    lines: chatOpens,
    measures: CHAT_OPEN_MEASURES,
    limit,
  })

  return {
    since: from,
    until: to,
    lines,
    operations: operations.slice(
      0,
      OPERATIONS_SHOWN,
    ),
    operationsTruncated: operations.length > OPERATIONS_SHOWN,
    memory: memoryPoints({ samples }),
    sends: sendWaits.rows,
    slowSends: sendWaits.slow.map(line => ({
      at: line.at,
      measure: line.measure,
      ms: line.ms,
      messageId: line.messageId,
      connection: line.connection,
      visibility: line.visibility,
      badge: line.status,
    })),
    chatOpens: openWaits.rows,
    slowChatOpens: openWaits.slow.map(line => ({
      at: line.at,
      measure: line.measure,
      ms: line.ms,
      titanId: line.titanId,
      messages: line.messages,
      connection: line.connection,
      visibility: line.visibility,
    })),
    slowest: slowest.map(line => ({
      at: line.at,
      operation: label({ line }),
      ms: line.ms,
      source: line.source,
      titanId: line.titanId,
      taskId: line.taskId,
    })),
  }
}
