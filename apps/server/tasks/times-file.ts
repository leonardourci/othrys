import { appendFileSync, closeSync, existsSync, fstatSync, openSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { chatFileLines, queueChatWrite, readAt, type ChatLine } from '#chat/log.ts'
import { log } from '#diagnostics/diagnostics.ts'
import type { TitanEvent } from '#store/model.ts'
import { STATE_KIND, type LogEntry } from '#store/log.ts'
import { replaceFile } from '#store/storage.ts'
import { firstLine } from '#chat/calls.ts'
import { sessionFields } from '#workers/session-facts.ts'
import { ENDED, IDLE, NOT_STARTED, RUNNING, type SavedStatus, type StateLine } from './state-changes.ts'

const TIMES_FILE = 'times.jsonl'
const TIMES_VERSION = 1
const TAIL_BYTES = 16 * 1024
const TAIL_GROWTH = 4
const LONG_COMMAND_MS = 10_000

const EVENTS_USED = new Set<string | undefined>([
  'card.outcome',
  'session.observed',
  'task.session',
])

const TURN_STATES: Record<string, string> = {
  working: RUNNING,
  finished: IDLE,
  interrupted: ENDED,
  ended: ENDED,
}

export interface TimeChange extends SavedStatus {
  by?: string
  why?: string
  derived?: true
}

export interface TimeCommand {
  id: string
  from: string
  to: string
  tool: string
  what: string
}

export interface TaskTimes {
  changes: TimeChange[]
  commands: TimeCommand[]
  bytes: number
}

const timesPath = ({ dir }: { dir: string }) => join(
  dir,
  TIMES_FILE,
)

const linesText = ({ lines }: { lines: (TimeChange | TimeCommand)[] }) => lines.map(line => `${JSON.stringify({
  v: TIMES_VERSION,
  ...line,
})}\n`).join('')

export function appendTimes({
  dir,
  lines,
  create = false,
}: {
  dir: string
  lines: (TimeChange | TimeCommand)[]
  create?: boolean
}): void {
  const path = timesPath({ dir })

  if (lines.length && (create || existsSync(path))) {
    appendFileSync(
      path,
      linesText({ lines }),
      { mode: 0o600 },
    )
  }
}

export const removeTimes = ({ dir }: { dir: string }) => rmSync(
  timesPath({ dir }),
  { force: true },
)

export const changeOf = ({ line }: { line: StateLine }): TimeChange => ({
  at: line.at,
  state: line.to,
  why: line.why,
  by: line.by,
})

export function longCommands({ lines }: { lines: Iterable<Pick<ChatLine, 'at' | 'kind' | 'text' | 'summary' | 'src'>> }): TimeCommand[] {
  const running = new Map<string, Omit<TimeCommand, 'to'>>()
  const commands: TimeCommand[] = []

  for (const line of lines) {
    const id = line.kind === 'tool' ? line.src?.call : undefined

    if (!id) {
      continue
    }

    if (line.summary) {
      const {
        tool,
        command,
        file,
        query,
        url,
        skill,
        description,
      } = line.summary
      const what = command ?? file ?? query ?? url ?? skill ?? description ?? line.text
      running.set(
        id,
        {
          id,
          from: line.at,
          tool,
          what: firstLine({ text: what }),
        },
      )
      continue
    }

    const started = running.get(id)
    running.delete(id)

    if (started && Date.parse(line.at) - Date.parse(started.from) >= LONG_COMMAND_MS) {
      commands.push({
        ...started,
        to: line.at,
      })
    }
  }

  return commands
}

function parseTimes({ text }: { text: string }): Omit<TaskTimes, 'bytes'> | undefined {
  if (!text.endsWith('\n')) {
    return undefined
  }

  const changes: TimeChange[] = []
  const commands = new Map<string, TimeCommand>()

  for (const part of text.trimEnd().split('\n')) {
    let line: Partial<TimeChange & TimeCommand> & { v?: number }

    try {
      line = JSON.parse(part) as typeof line
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        throw error
      }

      return undefined
    }

    if (line?.v !== TIMES_VERSION) {
      return undefined
    }

    if (line.state && line.at) {
      changes.push(line as TimeChange)
    } else if (line.id && line.from && line.to) {
      commands.set(
        line.id,
        line as TimeCommand,
      )
    } else {
      return undefined
    }
  }

  return {
    changes,
    commands: [...commands.values()],
  }
}

function readOpenTimes({
  fd,
  from,
}: {
  fd: number
  from?: string
}): TaskTimes | undefined {
  const size = fstatSync(fd).size
  let length = from === undefined ? size : Math.min(
    size,
    TAIL_BYTES,
  )
  let bytes = 0
  let times: Omit<TaskTimes, 'bytes'> | undefined
  let complete = false

  while (!complete) {
    const text = readAt({
      fd,
      start: size - length,
      end: size,
    }).toString('utf8')
    const whole = length === size
    bytes += length
    times = parseTimes({ text: whole ? text : text.slice(text.indexOf('\n') + 1) })

    const reachesStart = from !== undefined && times?.changes.some(change => change.at <= from)
    complete = whole || !times || reachesStart === true
    length = Math.min(
      size,
      length * TAIL_GROWTH,
    )
  }

  return times && {
    ...times,
    bytes,
  }
}

export function readTimes({
  titan,
  task,
  dir,
  from,
}: {
  titan: string
  task: string
  dir: string
  from?: string
}): TaskTimes | undefined {
  let fd: number | undefined

  try {
    fd = openSync(
      timesPath({ dir }),
      'r',
    )

    return readOpenTimes({
      fd,
      from,
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      log({
        level: 'warn',
        operation: 'times.read',
        titanId: titan,
        taskId: task,
        error,
      })
    }

    return undefined
  } finally {
    if (fd !== undefined) {
      closeSync(fd)
    }
  }
}

const eventOf = ({ entry }: { entry: LogEntry }) => entry.event as TitanEvent | undefined

function derivedChanges({ entries }: { entries: LogEntry[] }): TimeChange[] {
  let outcome: string | undefined

  return entries.flatMap(entry => {
    const { at } = entry
    const event = eventOf({ entry })

    if (entry.t === 'created') {
      return [
        {
          state: NOT_STARTED,
          at,
        },
      ]
    }

    if (event?.type === 'task.session' && event.data.started) {
      return [
        {
          state: RUNNING,
          at,
          derived: true as const,
        },
      ]
    }

    if (event?.type === 'card.outcome') {
      outcome = event.data.after?.state

      return [
        {
          state: outcome ?? IDLE,
          at,
          derived: true as const,
        },
      ]
    }

    if (event?.type !== 'session.observed') {
      return []
    }

    const fields = sessionFields({ event })
    const turnState = fields?.agent?.agentId ? undefined : TURN_STATES[fields?.activity ?? '']

    if (!turnState) {
      return []
    }

    return [
      {
        state: turnState === RUNNING ? RUNNING : outcome ?? turnState,
        at,
        derived: true as const,
      },
    ]
  })
}

const usedByTimes = ({ entry }: { entry: LogEntry }) => entry.t === 'created' || entry.t === STATE_KIND
  || EVENTS_USED.has(eventOf({ entry })?.type)

async function buildTimes({
  dir,
  decisions,
}: {
  dir: string
  decisions: string
}): Promise<Omit<TaskTimes, 'bytes'>> {
  const entries: LogEntry[] = []
  const chat: ChatLine[] = []

  for (const file of [
    decisions,
    'activity.log',
  ]) {
    const path = join(
      dir,
      file,
    )

    for await (const line of chatFileLines({ path })) {
      const entry = line as unknown as LogEntry

      if (line.kind === 'tool') {
        chat.push(line)
      } else if (usedByTimes({ entry })) {
        entries.push(entry)
      }
    }
  }

  const lines = entries.filter(entry => entry.t === STATE_KIND) as (StateLine & LogEntry)[]
  const linesFrom = lines[0]?.at
  const older = entries.filter(entry => {
    const beforeLines = linesFrom === undefined || entry.at < linesFrom

    return entry.t !== STATE_KIND && beforeLines
  }).sort((
    a,
    b,
  ) => a.at.localeCompare(b.at))

  return {
    changes: [
      ...derivedChanges({ entries: older }),
      ...lines.map(line => changeOf({ line })),
    ],
    commands: longCommands({ lines: chat }),
  }
}

const fileTime = ({ line }: { line: TimeChange | TimeCommand }) => 'state' in line ? line.at : line.to

const upToDate = ({
  changes,
  status,
}: {
  changes: TimeChange[]
  status?: SavedStatus
}) => !status || (changes.at(-1)?.state === status.state && changes.at(-1)?.at === status.at)

interface TimesSource {
  titan: string
  task: string
  dir: string
  decisions: string
  from?: string
  status(): SavedStatus | undefined
}

function keptTimes({
  status,
  ...source
}: TimesSource): TaskTimes | undefined {
  const kept = readTimes(source)

  return kept && upToDate({
    changes: kept.changes,
    status: status(),
  }) ? kept : undefined
}

async function rebuildTimes({
  titan,
  task,
  dir,
  decisions,
  status,
}: TimesSource): Promise<TaskTimes> {
  const started = performance.now()
  const built = await buildTimes({
    dir,
    decisions,
  })

  if (upToDate({
    changes: built.changes,
    status: status(),
  })) {
    try {
      replaceFile({
        path: timesPath({ dir }),
        text: linesText({
          lines: [
            ...built.changes,
            ...built.commands,
          ].sort((
            a,
            b,
          ) => fileTime({ line: a }).localeCompare(fileTime({ line: b }))),
        }),
      })
    } catch (error) {
      log({
        level: 'error',
        operation: 'times.write',
        titanId: titan,
        taskId: task,
        error,
      })
    }
  }

  log({
    operation: 'times.build',
    titanId: titan,
    taskId: task,
    ms: performance.now() - started,
  })

  return {
    ...built,
    bytes: 0,
  }
}

// KEEP: a rebuild takes its turn with the chat lines saved to the same log, so it never replaces a command it did not read.
export async function taskTimes({ ...source }: TimesSource): Promise<TaskTimes> {
  return keptTimes(source) ?? await queueChatWrite({
    path: join(
      source.dir,
      source.decisions,
    ),
    run: async () => keptTimes(source) ?? await rebuildTimes(source),
  })
}
