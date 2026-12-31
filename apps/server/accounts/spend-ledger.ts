import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, watch, type FSWatcher } from 'node:fs'
import { basename, join } from 'node:path'
import { isMainThread, parentPort, Worker } from 'node:worker_threads'
import { log } from '#diagnostics/diagnostics.ts'
import { othrysHome } from '#store/paths.ts'
import { privateDir, writeDurably } from '#store/storage.ts'
import { harnessOf } from '#agents/providers.ts'
import { readTranscript } from '#agents/transcript-read.ts'
import { readSpend, sumTokens, type SpendCursor, type SpendRead, type SpendRow, type Tokens } from './spend-read.ts'
import type { TurnUse } from './turn-uses.ts'

export interface SpendJob {
  titan: string
  task?: string
  project?: string
  session: string
  provider: string
  account?: string
  transcriptPath: string
  turnEnd?: true
  // The session's last turn: what it was for, and its end when the next one may already have begun.
  turn?: {
    startedAt?: string
    endedAt?: string
    uses: TurnUse[]
  }
  helper?: true
  cost?: number
}

export interface SpendLine {
  at: string
  titan: string
  task?: string
  project?: string
  session: string
  harness: string
  account?: string
  model: string
  tokens: Tokens
  transcript: string
  helper?: true
  uses?: TurnUse[]
  cost?: number
  cursor?: SpendCursor
}

const LEDGER = /^spend-\d{4}-\d{2}\.jsonl$/

const folder = () => join(
  othrysHome(),
  'usage',
)

const pad = ({ value }: { value: number }) => String(value).padStart(
  2,
  '0',
)

const dayOf = ({ at }: { at: Date }) => `${at.getFullYear()}-${pad({ value: at.getMonth() + 1 })}-${pad({ value: at.getDate() })}`

const fileOf = ({ at }: { at: string }) => join(
  folder(),
  `spend-${dayOf({ at: new Date(at) }).slice(
    0,
    7,
  )}.jsonl`,
)

function ledgerFiles({ from = '' }: { from?: string } = {}): string[] {
  if (!existsSync(folder())) {
    return []
  }

  return readdirSync(folder()).filter(name => LEDGER.test(name) && name >= `spend-${from}`)
    .sort()
    .map(name => join(
      folder(),
      name,
    ))
}

export function readLedger({ from }: { from?: string } = {}): SpendLine[] {
  return ledgerFiles({ from })
    .flatMap(path => readFileSync(
      path,
      'utf8',
    ).split('\n')
      .flatMap(line => {
        try {
          return line ? [JSON.parse(line) as SpendLine] : []
        } catch {
          return []
        }
      }))
}

export type TaskUses = Partial<Record<TurnUse, number>>

// The ledger only grows, so each file is read on from where the last read stopped.
const marked = new Map<string, {
  identity: string
  pos: number
  lines: SpendLine[]
}>()

function markedLines({ path }: { path: string }): SpendLine[] {
  const known = marked.get(path)
  const tail = readTranscript({
    cursor: {
      source: path,
      identity: known?.identity ?? '',
      pos: known?.pos ?? 0,
    },
  })

  if (!tail) {
    return []
  }

  const added = tail.lines.map(({ record }) => record as SpendLine).filter(line => line.uses)
  const before = known && !tail.reset ? known.lines : []
  const lines = [
    ...before,
    ...added,
  ]
  marked.set(
    path,
    {
      identity: tail.identity,
      pos: tail.end,
      lines,
    },
  )

  return lines
}

export function usesByTask(): Record<string, TaskUses> {
  const tasks: Record<string, TaskUses> = {}

  for (const line of ledgerFiles().flatMap(path => markedLines({ path }))) {
    if (!line.task) {
      continue
    }

    const spent = tasks[line.task] ?? {}
    tasks[line.task] = spent

    for (const use of line.uses ?? []) {
      spent[use] = (spent[use] ?? 0) + sumTokens({ tokens: line.tokens })
    }
  }

  return tasks
}

// ponytail: rebuilt from every ledger line once per server; keep a cursor file beside the ledger if startup slows.
let cursors: {
  byTranscript: Map<string, SpendCursor>
  bySession: Map<string, SpendCursor>
  bySubagent: Map<string, SpendCursor>
} | undefined

const savedCursors = () => {
  if (!existsSync(folder())) {
    cursors = undefined
  }

  if (!cursors) {
    cursors = {
      byTranscript: new Map(),
      bySession: new Map(),
      bySubagent: new Map(),
    }

    for (const line of readLedger()) {
      if (line.cursor) {
        cursors.byTranscript.set(
          line.transcript,
          line.cursor,
        )

        if (line.transcript.includes('/subagents/')) {
          cursors.bySubagent.set(
            subagentKey({
              session: line.session,
              path: line.transcript,
            }),
            line.cursor,
          )
        } else {
          cursors.bySession.set(
            line.session,
            line.cursor,
          )
        }
      }
    }
  }

  return cursors
}

function append({
  path,
  lines,
}: {
  path: string
  lines: SpendLine[]
}) {
  privateDir({ dir: folder() })
  let torn = false

  if (existsSync(path) && statSync(path).size > 0) {
    const fd = openSync(
      path,
      'r',
    )
    const last = Buffer.alloc(1)

    try {
      readSync(
        fd,
        last,
        0,
        1,
        statSync(path).size - 1,
      )
      torn = last[0] !== 10
    } finally {
      closeSync(fd)
    }
  }

  writeDurably({
    path,
    data: `${torn ? '\n' : ''}${lines.map(line => JSON.stringify(line)).join('\n')}\n`,
    flag: 'a',
  })
}

function usesAt({
  job: { turn },
  at,
}: {
  job: SpendJob
  at: string
}): TurnUse[] {
  const inTurn = turn?.startedAt !== undefined && Date.parse(at) >= Date.parse(turn.startedAt)

  return inTurn ? turn.uses : []
}

function linesOf({
  job,
  rows,
  cursor,
  now,
}: {
  job: SpendJob
  rows: SpendRow[]
  cursor: SpendCursor
  now: string
}): SpendLine[] {
  const groups = new Map<string, SpendLine>()

  for (const row of rows) {
    const at = row.at && Number.isFinite(Date.parse(row.at)) ? row.at : now
    const uses = usesAt({
      job,
      at,
    })
    const key = `${dayOf({ at: new Date(at) })}\n${row.model}\n${uses.join()}`
    const line = groups.get(key) ?? {
      at,
      titan: job.titan,
      ...(job.task ? { task: job.task } : {}),
      ...(job.project ? { project: job.project } : {}),
      session: job.session,
      harness: harnessOf({ provider: job.provider }),
      ...(job.account ? { account: job.account } : {}),
      model: row.model,
      tokens: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      },
      transcript: job.transcriptPath,
      ...job.helper ? { helper: true as const } : {},
      ...uses.length ? { uses } : {},
    }
    line.at = at > line.at ? at : line.at

    for (const kind of Object.keys(line.tokens) as (keyof Tokens)[]) {
      line.tokens[kind] += row.tokens[kind]
    }

    groups.set(
      key,
      line,
    )
  }

  const lines = [...groups.values()].sort((
    a,
    b,
  ) => a.at.localeCompare(b.at))
  const last = lines.at(-1)

  if (last) {
    last.cursor = cursor

    if (job.cost !== undefined) {
      last.cost = job.cost
    }
  }

  return lines
}

// ponytail: at most WATCHED transcripts wait for a late write at once, each for at most LATE_CHANGES changes; the oldest stops waiting first.
const WATCHED = 32
const LATE_CHANGES = 10
const watched = new Map<string, FSWatcher>()

function followLateWrites({
  job,
  changes = LATE_CHANGES,
}: {
  job: SpendJob
  changes?: number
}) {
  watched.get(job.transcriptPath)?.close()
  watched.delete(job.transcriptPath)
  let watcher: FSWatcher

  try {
    watcher = watch(
      job.transcriptPath,
      () => {
        watcher.close()
        watched.delete(job.transcriptPath)

        if (!countLogged({
          jobs: [job],
          watch: false,
        }) && changes > 1) {
          followLateWrites({
            job,
            changes: changes - 1,
          })
        }
      },
    )
  } catch {
    return
  }

  watcher.on(
    'error',
    () => {
      watcher.close()
      watched.delete(job.transcriptPath)
    },
  )
  watched.set(
    job.transcriptPath,
    watcher,
  )

  if (watched.size > WATCHED) {
    const [oldest] = watched
    oldest[1].close()
    watched.delete(oldest[0])
  }
}

const subagentFiles = ({ job }: { job: SpendJob }) => {
  if (harnessOf({ provider: job.provider }) !== 'claude') {
    return []
  }

  const dir = join(
    job.transcriptPath.replace(
      /\.jsonl$/,
      '',
    ),
    'subagents',
  )

  return existsSync(dir) ? readdirSync(dir).filter(name => /^agent-.+\.jsonl$/.test(name))
    .map(name => join(
      dir,
      name,
    )) : []
}

const subagentKey = ({
  session,
  path,
}: {
  session: string
  path: string
}) => `${session}/${basename(path)}`

function saveRead({
  job,
  read,
}: {
  job: SpendJob
  read: SpendRead
}): void {
  const lines = linesOf({
    job,
    rows: read.rows,
    cursor: read.cursor,
    now: new Date().toISOString(),
  })
  const byFile = new Map<string, SpendLine[]>()

  for (const line of lines) {
    const path = fileOf({ at: line.at })
    byFile.set(
      path,
      [
        ...byFile.get(path) ?? [],
        line,
      ],
    )
  }

  for (const [
    path,
    fileLines,
  ] of byFile) {
    append({
      path,
      lines: fileLines,
    })
  }

  savedCursors().byTranscript.set(
    job.transcriptPath,
    read.cursor,
  )
}

function readSubagents({ job }: { job: SpendJob }) {
  const saved = savedCursors()

  return subagentFiles({ job }).map(path => {
    const key = subagentKey({
      session: job.session,
      path,
    })
    const copiedSubagentCursor = saved.bySubagent.get(key)

    return {
      key,
      path,
      read: readSpend({
        provider: job.provider,
        path,
        cursor: saved.byTranscript.get(path) ?? (copiedSubagentCursor && {
          ...copiedSubagentCursor,
          identity: '',
        }),
        until: job.turn?.endedAt,
      }),
    }
  })
}

function withComputerUse({
  turn,
  reads,
}: {
  turn: SpendJob['turn']
  reads: (SpendRead | undefined)[]
}): SpendJob['turn'] {
  if (!turn?.startedAt || turn.uses.includes('computer')) {
    return turn
  }

  const startedAt = Date.parse(turn.startedAt)
  const controlled = reads.flatMap(read => read?.computerAt ?? [])
    .some(at => Date.parse(at) >= startedAt)

  return controlled ? {
    ...turn,
    uses: [
      ...turn.uses,
      'computer',
    ],
  } : turn
}

function countSpend({
  jobs,
  watch: readLateWrites = true,
}: {
  jobs: SpendJob[]
  watch?: boolean
}): boolean {
  const saved = savedCursors()
  let counted = false

  for (const job of jobs) {
    const late = { ...job }

    if (job.turnEnd && readLateWrites) {
      followLateWrites({ job: late })
    }

    const copiedTranscriptCursor = saved.bySession.get(job.session)
    const main = readSpend({
      provider: job.provider,
      path: job.transcriptPath,
      cursor: saved.byTranscript.get(job.transcriptPath) ?? (copiedTranscriptCursor && {
        ...copiedTranscriptCursor,
        identity: '',
      }),
      until: job.turn?.endedAt,
    })
    const subagents = readSubagents({ job })
    const turn = withComputerUse({
      turn: job.turn,
      reads: [
        main,
        ...subagents.map(({ read }) => read),
      ],
    })
    late.turn = turn

    if (main?.rows.length) {
      saveRead({
        job: {
          ...job,
          turn,
        },
        read: main,
      })
      counted = true
      // The next write may already belong to the next turn, which reports its own cost.
      delete late.cost
      saved.bySession.set(
        job.session,
        main.cursor,
      )
    }

    for (const {
      key,
      path,
      read,
    } of subagents) {
      if (!read?.rows.length) {
        continue
      }

      saveRead({
        job: {
          ...job,
          turn,
          transcriptPath: path,
          cost: undefined,
        },
        read,
      })
      counted = true
      saved.bySubagent.set(
        key,
        read.cursor,
      )
    }
  }

  return counted
}

if (!isMainThread && process.env.OTHRYS_SPEND_LEDGER_WORKER === '1') {
  parentPort!.on(
    'message',
    (jobs: SpendJob[]) => {
      countLogged({ jobs })
      parentPort!.postMessage('done')
    },
  )
}

function countLogged({
  jobs,
  watch: readLateWrites,
}: {
  jobs: SpendJob[]
  watch?: boolean
}): boolean {
  try {
    return countSpend({
      jobs,
      watch: readLateWrites,
    })
  } catch (error) {
    log({
      level: 'error',
      operation: 'spend.ledger',
      error,
    })

    return false
  }
}

const savedListeners = new Set<() => void>()

export function onSpendSaved({ saved }: { saved(): void }): () => void {
  savedListeners.add(saved)

  return () => {
    savedListeners.delete(saved)
  }
}

let worker: Worker | undefined
let busy = false
const queued: SpendJob[] = []

function next() {
  if (busy || !queued.length) {
    return
  }

  busy = true
  worker ??= new Worker(
    new URL(import.meta.url),
    {
      env: {
        ...process.env,
        OTHRYS_SPEND_LEDGER_WORKER: '1',
      },
    },
  ).on(
    'message',
    () => {
      busy = false
      next()

      for (const saved of savedListeners) {
        saved()
      }
    },
  )
    .on(
      'error',
      error => {
        log({
          level: 'error',
          operation: 'spend.ledger',
          error,
        })
        worker = undefined
        busy = false
        next()
      },
    )
  worker.unref()
  worker.postMessage(queued.splice(0))
}

export function queueSpend({ jobs }: { jobs: SpendJob[] }): void {
  queued.push(...jobs)
  next()
}
