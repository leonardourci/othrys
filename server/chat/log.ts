import { appendFile, mkdir } from 'node:fs/promises'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { titanFiles } from '#store/file-home.ts'
import { othrysHome } from '#store/paths.ts'
import { redact } from '#oracle/text.ts'
import { firstLine, shortened } from '#titan/calls.ts'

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

export interface ChatLine {
  n: number
  id: string
  at: string
  kind: ChatKind
  text: string
  full?: string
}

const PREVIEW_CHARS = 300
const TOOL_NOTE_CHARS = 120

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
      if (!text) {
        continue
      }

      let line: ChatLine

      try {
        line = JSON.parse(text) as ChatLine
      } catch (error) {
        if (error instanceof SyntaxError) {
          continue
        }

        throw error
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

async function write({
  titanId,
  entries,
}: {
  titanId: string
  entries: ChatInput[]
}): Promise<number> {
  const path = chatLogPath({ titanId })
  const state = load({ path })
  const lines: string[] = []
  const sizes = new Map<string, number>()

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

  for (const entry of entries) {
    if (state.ids.has(entry.id)) {
      continue
    }

    const text = redact({ text: entry.text })
    const preview = entry.kind === 'tool'
      ? shortened({
        text: firstLine({ text }),
        max: TOOL_NOTE_CHARS,
      })
      : shortened({
        text,
        max: PREVIEW_CHARS,
      })
    const line: ChatLine = {
      n: ++state.n,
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
      const offset = sizes.get(target) ?? statSync(
        target,
        { throwIfNoEntry: false },
      )?.size ?? 0
      const length = Buffer.byteLength(body)

      await appendFile(
        target,
        `${body}\n`,
        { mode: 0o600 },
      )
      sizes.set(
        target,
        offset + length + 1,
      )
      line.full = `${file}@${offset}+${length}`
    }

    state.ids.add(entry.id)
    lines.push(JSON.stringify(line))
  }

  if (lines.length) {
    const separator = state.needsNewline ? '\n' : ''
    await appendFile(
      path,
      `${separator}${lines.join('\n')}\n`,
      { mode: 0o600 },
    )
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
