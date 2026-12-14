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
  // A message's first ~300 characters, or a tool's first line.
  text: string
  // Where the whole text is kept: <YYYY-MM>.log@<offset>+<length> in chat/outputs/.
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
}

// Per log, one chain of writes: entries land in order and nothing locks.
const queues = new Map<string, Promise<unknown>>()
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
  }

  if (existsSync(path)) {
    for (const text of readFileSync(
      path,
      'utf8',
    ).split('\n')) {
      try {
        const line = JSON.parse(text) as ChatLine

        state.n = Math.max(
          state.n,
          line.n,
        )
        state.ids.add(line.id)
      } catch {
        // A torn last line holds no entry.
      }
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
    await appendFile(
      path,
      `${lines.join('\n')}\n`,
      { mode: 0o600 },
    )
  }

  return lines.length
}

// Adds entries in the background; an entry whose id the log already holds is skipped, so a replayed feed adds nothing twice.
export function appendChat({
  titanId,
  entries,
}: {
  titanId: string
  entries: ChatInput[]
}): Promise<number> {
  const path = chatLogPath({ titanId })
  const run = (queues.get(path) ?? Promise.resolve()).catch(() => {})
    .then(() => write({
      titanId,
      entries,
    }))

  queues.set(
    path,
    run,
  )

  return run
}
