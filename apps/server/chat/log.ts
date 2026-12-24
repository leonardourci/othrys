import { setImmediate } from 'node:timers/promises'
import { link, mkdir, open, rename, rm } from 'node:fs/promises'
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { TitanError } from '#store/errors.ts'
import { titanFiles } from '#store/file-home.ts'
import { LOADING_YIELD_MS } from '#store/loading.ts'
import { othrysHome } from '#store/paths.ts'
import { redact } from '#oracle/text.ts'
import { firstLine, type ToolCall } from '#titan/calls.ts'

const HISTORY_WRITE_ROWS = 128

export const CHAT_KINDS = [
  'owner',
  'agent',
  'tool',
  'milestone',
] as const

export type ChatKind = typeof CHAT_KINDS[number]

interface ChatSource {
  session: string
  offset: number
  role: string
  reference: string
  block?: number
  call?: string
  final?: boolean
}

export interface ChatInput {
  summary?: ToolCall
  id: string
  at: string
  kind: ChatKind
  text: string
  src?: ChatSource
}

export interface ChatLine extends ChatInput {
  n: number
  full?: string
}

export const chatDir = ({ titanId }: { titanId: string }) => join(
  titanFiles({
    home: othrysHome(),
    titan: titanId,
  }),
  'chat',
)

export const chatLogPath = ({ dir }: { dir: string }) => join(
  dir,
  'chat.log',
)

export const outputsPath = ({
  dir,
  file,
}: {
  dir: string
  file: string
}) => join(
  dir,
  'outputs',
  file,
)

export const backfillDir = ({ dir }: { dir: string }) => join(
  dir,
  'backfill',
)

const OUTPUT_POINTER = /^(\d{4}-\d{2}\.log)@(\d+)\+(\d+)$/

export function outputPointer({ pointer }: { pointer: string }) {
  const match = OUTPUT_POINTER.exec(pointer)

  if (!match) {
    return undefined
  }

  const start = Number(match[2])
  const length = Number(match[3])

  const safeRange = [
    start,
    length,
    start + length + 1,
  ].every(Number.isSafeInteger)

  if (!safeRange) {
    return undefined
  }

  return {
    file: match[1],
    start,
    length,
  }
}

interface Known {
  n: number
  ids: Set<string>
  needsNewline: boolean
  skipEntriesBefore?: string
  newestChatAt?: string
}

const writeQueues = new Map<string, Promise<unknown>>()
const known = new Map<string, Known>()

export function parseChatLine({ text }: { text: string }): ChatLine | undefined {
  if (!text) {
    return undefined
  }

  try {
    return JSON.parse(text) as ChatLine
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined
    }

    throw error
  }
}

const KNOWN_TAIL_BYTES = 4 * 1024 * 1024

export function readAt({
  fd,
  start,
  end,
}: {
  fd: number
  start: number
  end: number
}): Buffer {
  const buffer = Buffer.alloc(end - start)

  let offset = 0

  while (offset < buffer.length) {
    const count = readSync(
      fd,
      buffer,
      offset,
      buffer.length - offset,
      start + offset,
    )

    if (!count) {
      throw new TitanError({
        code: 'NOT_FOUND',
        message: 'Chat file ended during the read',
      })
    }

    offset += count
  }

  return buffer
}

function rememberTail({
  state,
  buffer,
  start,
}: {
  state: Known
  buffer: Buffer
  start: number
}) {
  const newline = start > 0 ? buffer.indexOf(10) : -1

  if (start > 0 && newline < 0) {
    return
  }

  const contents = buffer.subarray(newline + 1).toString('utf8')

  for (const text of contents.split('\n')) {
    const line = parseChatLine({ text })

    if (!line) {
      continue
    }

    state.n = Math.max(
      state.n,
      line.n,
    )
    state.ids.add(line.id)

    if (line.kind && (state.newestChatAt === undefined || line.at > state.newestChatAt)) {
      state.newestChatAt = line.at
    }

    if (start > 0 && (state.skipEntriesBefore === undefined || line.at < state.skipEntriesBefore)) {
      state.skipEntriesBefore = line.at
    }
  }
}

export function alreadyInLog({
  state,
  entry,
}: {
  state: Known
  entry: {
    id: string
    at: string
  }
}) {
  const cutoff = state.skipEntriesBefore

  return state.ids.has(entry.id) || (cutoff !== undefined && entry.at < cutoff)
}

export function load({ path }: { path: string }): Known {
  const found = known.get(path)

  if (found) {
    return found
  }

  const state: Known = {
    n: 0,
    ids: new Set(),
    needsNewline: false,
  }

  if (existsSync(path)) {
    const size = statSync(path).size
    let start = size
    const fd = openSync(
      path,
      'r',
    )
    let buffer: Buffer = Buffer.alloc(0)

    try {
      while (start > 0 && !state.ids.size) {
        const end = start
        start = Math.max(
          0,
          end - KNOWN_TAIL_BYTES,
        )
        const chunk = readAt({
          fd,
          start,
          end,
        })
        buffer = buffer.length ? Buffer.concat([
          chunk,
          buffer,
        ]) : chunk
        rememberTail({
          state,
          buffer,
          start,
        })
      }
    } finally {
      closeSync(fd)
    }

    state.needsNewline = size > 0 && buffer.at(-1) !== 10
  }

  known.set(
    path,
    state,
  )

  return state
}

async function appendSynced({
  path,
  data,
  minimumSize = 0,
}: {
  path: string
  data: string
  minimumSize?: number
}) {
  const handle = await open(
    path,
    'a',
    0o600,
  )

  try {
    if (minimumSize > 0 && (await handle.stat()).size < minimumSize) {
      await handle.truncate(minimumSize)
    }

    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export interface PendingOutputs {
  start: number
  offset: number
  data: string
}

function outputStart({
  dir,
  file,
}: {
  dir: string
  file: string
}): number {
  const size = statSync(
    outputsPath({
      dir,
      file,
    }),
    { throwIfNoEntry: false },
  )?.size

  if (size !== undefined && size > 0) {
    return size
  }

  const directory = backfillDir({ dir })
  const staged = existsSync(directory)
    ? readdirSync(directory).filter(name => name.endsWith('.jsonl'))
      .map(name => join(
        directory,
        name,
      ))
    : []
  let start = 0

  for (const path of [
    chatLogPath({ dir }),
    ...staged,
  ]) {
    for (const line of chatLinesInFile({ path })) {
      const pointer = line.full && outputPointer({ pointer: line.full })

      if (pointer && pointer.file === file) {
        start = Math.max(
          start,
          pointer.start + pointer.length + 1,
        )
      }
    }
  }

  return start
}

export function toolPreview({ text }: { text: string }): string {
  const [line] = text.split(
    /[\r\n]/,
    1,
  )

  return firstLine({ text: line })
}

export function shapeEntry({
  dir,
  entry,
  n,
  outputs,
}: {
  dir: string
  entry: ChatInput
  n: number
  outputs: Map<string, PendingOutputs>
}): ChatLine {
  const text = redact({ text: entry.text })
  const preview = entry.kind === 'tool' ? toolPreview({ text }) : text
  const line: ChatLine = {
    n,
    id: entry.id,
    at: entry.at,
    kind: entry.kind,
    text: preview,
  }

  if (entry.summary) {
    line.summary = entry.summary
  }

  if (entry.src) {
    line.src = entry.src
  }

  if (entry.kind === 'tool') {
    const file = `${entry.at.slice(
      0,
      7,
    )}.log`
    const body = JSON.stringify(text)
    const target = outputsPath({
      dir,
      file,
    })
    let pending = outputs.get(target)

    if (!pending) {
      const start = outputStart({
        dir,
        file,
      })
      pending = {
        start,
        offset: start,
        data: '',
      }
    }

    const length = Buffer.byteLength(body)

    line.full = `${file}@${pending.offset}+${length}`
    pending.data += `${body}\n`
    pending.offset += length + 1
    outputs.set(
      target,
      pending,
    )
  }

  return line
}

export async function flushOutputs({ outputs }: { outputs: Map<string, PendingOutputs> }) {
  for (const [
    target,
    pending,
  ] of outputs) {
    await appendSynced({
      path: target,
      data: pending.data,
      minimumSize: pending.start,
    })
  }
}

export async function ensureOutputs({ dir }: { dir: string }) {
  await mkdir(
    join(
      dir,
      'outputs',
    ),
    {
      recursive: true,
      mode: 0o700,
    },
  )
}

async function write({
  dir,
  entries,
}: {
  dir: string
  entries: ChatInput[]
}): Promise<number> {
  const path = chatLogPath({ dir })
  const recovering = !known.has(path)
  const state = load({ path })
  const lines: string[] = []
  const outputs = new Map<string, PendingOutputs>()

  await ensureOutputs({ dir })

  for (const entry of entries) {
    if (alreadyInLog({
      state,
      entry,
    })) {
      continue
    }

    const line = shapeEntry({
      dir,
      entry,
      n: ++state.n,
      outputs,
    })

    state.ids.add(entry.id)
    lines.push(JSON.stringify(line))
  }

  await flushOutputs({ outputs })

  if (lines.length || state.needsNewline || (recovering && state.ids.size)) {
    const separator = state.needsNewline ? '\n' : ''
    await appendSynced({
      path,
      data: lines.length ? `${separator}${lines.join('\n')}\n` : separator,
    })
    state.needsNewline = false
  }

  return lines.length
}

function queueWrite<T>({
  path,
  run,
}: {
  path: string
  run(): Promise<T>
}): Promise<T> {
  const previous = writeQueues.get(path)
  const queued = previous ? previous.then(
    run,
    run,
  ) : run()

  writeQueues.set(
    path,
    queued,
  )

  return queued
}

export function queueChatWrite<T>({
  path,
  run,
}: {
  path: string
  run(): Promise<T>
}): Promise<T> {
  return queueWrite({
    path,
    run: async () => {
      try {
        return await run()
      } catch (error) {
        known.delete(path)
        throw error
      }
    },
  })
}

export function appendChat({
  dir,
  entries,
}: {
  dir: string
  entries: ChatInput[]
}): Promise<number> {
  return queueChatWrite({
    path: chatLogPath({ dir }),
    run: () => write({
      dir,
      entries,
    }),
  })
}

export function stageChat({
  dir,
  entries,
  file,
}: {
  dir: string
  entries: ChatInput[]
  file: string
}) {
  return queueWrite({
    path: chatLogPath({ dir }),
    run: async () => {
      const outputs = new Map<string, PendingOutputs>()
      const lines = entries.map(entry => JSON.stringify(shapeEntry({
        dir,
        entry,
        n: 0,
        outputs,
      })))

      await ensureOutputs({ dir })
      await flushOutputs({ outputs })

      if (lines.length) {
        await appendSynced({
          path: file,
          data: `${lines.join('\n')}\n`,
        })
      }
    },
  })
}

function chatLinesInFile({ path }: { path: string }): ChatLine[] {
  return existsSync(path) ? readFileSync(
    path,
    'utf8',
  ).split('\n')
    .flatMap(text => parseChatLine({ text }) ?? []) : []
}

export async function* chatFileLines({ path }: { path: string }): AsyncGenerator<ChatLine> {
  let file

  try {
    file = await open(
      path,
      'r',
    )
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return
    }

    throw error
  }

  try {
    for await (const text of file.readLines()) {
      const line = parseChatLine({ text })

      if (line) {
        yield line
      }
    }
  } finally {
    await file.close()
  }
}

export async function countChatLines({ path }: { path: string }): Promise<number> {
  let count = 0
  const lines = chatFileLines({ path })

  while (!(await lines.next()).done) {
    count++
  }

  return count
}

export function commitHistory({
  dir,
  staged,
  restoreLine,
}: {
  dir: string
  staged: string[]
  restoreLine?({ line }: { line: ChatLine }): ChatLine
}): Promise<{
  expected: number
  written: number
}> {
  const path = chatLogPath({ dir })

  const run = async () => {
    const lines = new Map<string, ChatLine>()
    const outputs = new Map<string, PendingOutputs>()

    let nextYield = performance.now() + LOADING_YIELD_MS

    for (const file of [
      ...staged,
      path,
    ]) {
      for await (const saved of chatFileLines({ path: file })) {
        if (performance.now() >= nextYield) {
          await setImmediate()
          nextYield = performance.now() + LOADING_YIELD_MS
        }

        if (lines.has(saved.id)) {
          continue
        }

        let line = restoreLine ? restoreLine({ line: saved }) : saved

        if (line.kind === 'tool' && !line.full) {
          line = shapeEntry({
            dir,
            entry: line,
            n: line.n,
            outputs,
          })
        }

        lines.set(
          line.id,
          line,
        )
      }
    }

    const ordered = [...lines.values()].toSorted((
      a,
      b,
    ) => a.at.localeCompare(b.at))
    const next = `${path}.next`

    await ensureOutputs({ dir })
    await flushOutputs({ outputs })
    await rm(
      next,
      { force: true },
    )
    const replacement = await open(
      next,
      'w',
      0o600,
    )

    try {
      let batch: string[] = []

      for (const [
        index,
        line,
      ] of ordered.entries()) {
        if (performance.now() >= nextYield) {
          await setImmediate()
          nextYield = performance.now() + LOADING_YIELD_MS
        }

        batch.push(`${JSON.stringify({
          ...line,
          n: index + 1,
        })}\n`)

        if (batch.length === HISTORY_WRITE_ROWS || index + 1 === ordered.length) {
          await replacement.writeFile(batch.join(''))
          batch = []
        }
      }

      await replacement.sync()
    } finally {
      await replacement.close()
    }

    const written = await countChatLines({ path: next })

    if (written !== ordered.length) {
      throw new TitanError({
        code: 'chat_backfill_count',
        message: `The replacement chat log holds ${written} lines, expected ${ordered.length}`,
      })
    }

    await link(
      path,
      `${path}.before-backfill`,
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'EEXIST') {
        throw error
      }
    })
    await rename(
      next,
      path,
    )
    known.delete(path)

    return {
      expected: ordered.length,
      written,
    }
  }

  return queueWrite({
    path,
    run,
  })
}
