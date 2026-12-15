import { mkdir, open } from 'node:fs/promises'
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
  const outputs = new Map<string, {
    offset: number
    data: string
  }>()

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
      ? text.split(
        /\r\n?|\n/,
        1,
      )[0]
      : messagePreview({ text })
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
      const pending = outputs.get(target) ?? {
        offset: statSync(
          target,
          { throwIfNoEntry: false },
        )?.size ?? 0,
        data: '',
      }
      const offset = pending.offset
      const length = Buffer.byteLength(body)

      pending.data += `${body}\n`
      pending.offset += length + 1
      outputs.set(
        target,
        pending,
      )
      line.full = `${file}@${offset}+${length}`
    }

    state.ids.add(entry.id)
    lines.push(JSON.stringify(line))
  }

  for (const [
    target,
    pending,
  ] of outputs) {
    await appendSynced({
      path: target,
      data: pending.data,
    })
  }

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
