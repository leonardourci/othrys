import { link, mkdir, open, rename, rm } from 'node:fs/promises'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { titanFiles } from '#store/file-home.ts'
import { othrysHome } from '#store/paths.ts'
import { redact } from '#oracle/text.ts'

export const CHAT_KINDS = [
  'owner',
  'agent',
  'tool',
  'milestone',
] as const

export type ChatKind = typeof CHAT_KINDS[number]

export interface ChatInput {
  id: string
  at: string
  kind: ChatKind
  text: string
}

export interface ChatLine extends ChatInput {
  n: number
  full?: string
}

const PREVIEW_CHARS = 300

function messagePreview({ text }: { text: string }) {
  let preview = ''
  let count = 0

  for (const character of text) {
    if (count === PREVIEW_CHARS) {
      break
    }

    preview += character
    count++
  }

  return preview
}

export const chatDir = ({ titanId }: { titanId: string }) => join(
  titanFiles({
    home: othrysHome(),
    titan: titanId,
  }),
  'chat',
)

export const chatLogPath = ({ titanId }: { titanId: string }) => join(
  chatDir({ titanId }),
  'chat.log',
)

export const outputsPath = ({
  titanId,
  file,
}: {
  titanId: string
  file: string
}) => join(
  chatDir({ titanId }),
  'outputs',
  file,
)

interface Known {
  n: number
  ids: Set<string>
  needsNewline: boolean
}

const writeQueues = new Map<string, Promise<number>>()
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

// ponytail: reads the whole log once per process to learn the last number and every id; index the ids if logs outgrow memory.
function load({ path }: { path: string }): Known {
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
    const contents = readFileSync(
      path,
      'utf8',
    )
    state.needsNewline = contents.length > 0 && !contents.endsWith('\n')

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
    }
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
}: {
  path: string
  data: string
}) {
  const handle = await open(
    path,
    'a',
    0o600,
  )

  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

interface PendingOutputs {
  offset: number
  data: string
}

// One log line for an entry; a text that does not fit its preview is queued in outputs, which the caller syncs before the line.
function shapeEntry({
  titanId,
  entry,
  n,
  outputs,
}: {
  titanId: string
  entry: ChatInput
  n: number
  outputs: Map<string, PendingOutputs>
}): ChatLine {
  const text = redact({ text: entry.text })
  const preview = entry.kind === 'tool'
    ? text.split(
      /\r\n?|\n/,
      1,
    )[0]
    : messagePreview({ text })
  const line: ChatLine = {
    n,
    id: entry.id,
    at: entry.at,
    kind: entry.kind,
    text: preview,
  }

  if (preview !== text) {
    const file = `${entry.at.slice(
      0,
      7,
    )}.log`
    const body = JSON.stringify(text)
    const target = outputsPath({
      titanId,
      file,
    })
    const pending = outputs.get(target) ?? {
      offset: statSync(
        target,
        { throwIfNoEntry: false },
      )?.size ?? 0,
      data: '',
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

async function flushOutputs({ outputs }: { outputs: Map<string, PendingOutputs> }) {
  for (const [
    target,
    pending,
  ] of outputs) {
    await appendSynced({
      path: target,
      data: pending.data,
    })
  }
}

async function ensureOutputs({ titanId }: { titanId: string }) {
  await mkdir(
    join(
      chatDir({ titanId }),
      'outputs',
    ),
    {
      recursive: true,
      mode: 0o700,
    },
  )
}

async function write({
  titanId,
  entries,
}: {
  titanId: string
  entries: ChatInput[]
}): Promise<number> {
  const path = chatLogPath({ titanId })
  const recovering = !known.has(path)
  const state = load({ path })
  const lines: string[] = []
  const outputs = new Map<string, PendingOutputs>()

  await ensureOutputs({ titanId })

  for (const entry of entries) {
    if (state.ids.has(entry.id)) {
      continue
    }

    const line = shapeEntry({
      titanId,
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

export function appendChat({
  titanId,
  entries,
}: {
  titanId: string
  entries: ChatInput[]
}): Promise<number> {
  const path = chatLogPath({ titanId })
  const previous = writeQueues.get(path)
  const writeBatch = () => write({
    titanId,
    entries,
  }).catch(error => {
    known.delete(path)
    throw error
  })
  const run = previous ? previous.then(
    writeBatch,
    writeBatch,
  ) : writeBatch()

  writeQueues.set(
    path,
    run,
  )

  return run
}

// Writes entries as unnumbered lines of a staging file, their long texts already in outputs, for commitHistory to number.
export async function stageChat({
  titanId,
  entries,
  file,
}: {
  titanId: string
  entries: ChatInput[]
  file: string
}) {
  const outputs = new Map<string, PendingOutputs>()
  const lines = entries.map(entry => JSON.stringify(shapeEntry({
    titanId,
    entry,
    n: 0,
    outputs,
  })))

  await ensureOutputs({ titanId })
  await flushOutputs({ outputs })

  if (lines.length) {
    await appendSynced({
      path: file,
      data: `${lines.join('\n')}\n`,
    })
  }
}

function linesOf({ path }: { path: string }): ChatLine[] {
  return existsSync(path) ? readFileSync(
    path,
    'utf8',
  ).split('\n')
    .flatMap(text => parseChatLine({ text }) ?? []) : []
}

// Puts the staged history before the live lines: one file in time order, numbered afresh, swapped in whole.
// The log it replaces stays beside it as chat.log.before-backfill. It runs in the same queue as appends, so no entry
// lands between reading the log and swapping it.
export function commitHistory({
  titanId,
  staged,
}: {
  titanId: string
  staged: string[]
}): Promise<{
  expected: number
  written: number
}> {
  const path = chatLogPath({ titanId })

  const run = async () => {
    const lines = new Map<string, ChatLine>()

    for (const line of [
      ...staged.flatMap(file => linesOf({ path: file })),
      ...linesOf({ path }),
    ]) {
      if (!lines.has(line.id)) {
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
      .map((
        line,
        index,
      ) => JSON.stringify({
        ...line,
        n: index + 1,
      }))
    const next = `${path}.next`

    await ensureOutputs({ titanId })
    await rm(
      next,
      { force: true },
    )
    await appendSynced({
      path: next,
      data: ordered.length ? `${ordered.join('\n')}\n` : '',
    })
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
      written: linesOf({ path }).length,
    }
  }

  const previous = writeQueues.get(path)
  const queued = previous ? previous.then(
    run,
    run,
  ) : run()

  writeQueues.set(
    path,
    queued.then(
      () => 0,
      () => 0,
    ),
  )

  return queued
}
