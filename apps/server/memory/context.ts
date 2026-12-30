import { createHash } from 'node:crypto'
import { memoryPath } from './files.ts'
import { START_MEMORY_TOKENS } from './names.ts'
import { BLOCK_START } from './notes.ts'

export const WORKER_MEMORY_CONTEXT_TOKENS = 12000
export const MEMORY_CONTEXT_INSTRUCTIONS = 'Othrys supplies the current saved memory from the files below. This snapshot replaces earlier memory snapshots. Omitted entries remain available at the paths shown; read or edit the files when needed.'
export const MEMORY_CHANGE_INSTRUCTIONS = 'Othrys supplies changes to saved memory. Added lines replace removed lines; unlisted memory still applies.'
export const MEMORY_BYTES_PER_TOKEN = 3
export const MEMORY_SOURCE = 'memory-source:'

export interface MemoryText {
  file: string
  text: string
}

export const memorySourceHashes = ({ memory }: { memory: MemoryText[] }) => new Map(memory.map(({
  file,
  text,
}) => [
  `${MEMORY_SOURCE}${file}`,
  createHash('sha256').update(text)
    .digest('base64url'),
]))

const sealedMemory = ({ text }: { text: string }) => text.replace(
  /<\/othrys-(digest|memory)/gi,
  '<\\/othrys-$1',
)

const memoryHeader = ({ file }: { file: string }) => `Memory file ${memoryPath({ file })}:\n`

export function memoryContextParts({
  memory,
  tokens = START_MEMORY_TOKENS,
}: {
  memory: MemoryText[]
  tokens?: number
}): Map<string, string> {
  const files = memory.map(({
    file,
    text,
  }) => {
    const path = memoryPath({ file })

    return {
      file,
      text: sealedMemory({ text }),
      path,
      overflow: `Additional memory is in ${path}; read it when needed.`,
    }
  })
  const pathBytes = files.reduce(
    (
      bytes,
      file,
    ) => bytes + Buffer.byteLength(file.overflow),
    0,
  )
  const limit = tokens * MEMORY_BYTES_PER_TOKEN
  const textBytes = memory.reduce(
    (
      bytes,
      { text },
    ) => bytes + Buffer.byteLength(text),
    0,
  )
  let remaining = textBytes <= limit ? Infinity : Math.max(
    0,
    limit - pathBytes,
  )
  const parts = new Map<string, string>()

  for (const {
    file,
    text,
    path,
    overflow,
  } of files) {
    const header = memoryHeader({ file })
    const complete = text.trim() ? `${header}${text}` : `Memory file ${path} is empty; create it to save memory there.`

    const completeBytes = Buffer.byteLength(complete) - Buffer.byteLength(overflow)

    if (completeBytes <= remaining) {
      parts.set(
        `memory:${file}`,
        complete,
      )
      remaining -= completeBytes
      continue
    }

    let available = Math.max(
      0,
      remaining - Buffer.byteLength(`${header}\n`),
    )
    const selected: string[] = []
    const headings: string[] = []

    for (const block of text.split(BLOCK_START)) {
      const heading = /^(#{1,6}) [^\n]*\n*/.exec(block)
      const body = heading ? block.slice(heading[0].length) : block

      if (heading) {
        headings.length = heading[1].length
        headings[heading[1].length - 1] = heading[0]
      }

      if (!body.trim()) {
        continue
      }

      const entry = `${headings.join('')}${body}`
      const bytes = Buffer.byteLength(entry)

      if (bytes <= available) {
        selected.push(entry)
        available -= bytes
        headings.length = 0
      }
    }

    const excerpt = selected.join('')
    const rendered = excerpt ? `${header}${excerpt}\n${overflow}` : overflow
    parts.set(
      `memory:${file}`,
      rendered,
    )
    remaining -= Buffer.byteLength(rendered) - Buffer.byteLength(overflow)
  }

  return parts
}

function scopedLines({ text }: { text: string }): {
  key: string
  text: string
  section: string
}[] {
  const headings: string[] = []

  return text.split('\n').filter(line => line.trim())
    .map(line => {
      const heading = /^(#{1,6}) /.exec(line)

      if (heading) {
        headings.length = heading[1].length
        headings[heading[1].length - 1] = line
      }

      const section = headings.filter(Boolean).join(' / ')

      return {
        key: `${section}\n${line}`,
        text: line,
        section: heading ? '' : section,
      }
    })
}

function extraLines({
  from,
  against,
}: {
  from: ReturnType<typeof scopedLines>
  against: ReturnType<typeof scopedLines>
}): ReturnType<typeof scopedLines> {
  const counts = new Map<string, number>()

  for (const { key } of against) {
    counts.set(
      key,
      (counts.get(key) ?? 0) + 1,
    )
  }

  return from.flatMap(({
    key,
    text,
    section,
  }) => {
    const remaining = counts.get(key) ?? 0

    if (remaining > 0) {
      counts.set(
        key,
        remaining - 1,
      )

      return []
    }

    return [
      {
        key,
        text,
        section,
      },
    ]
  })
}

export function changedMemoryText({
  file,
  before,
  text,
  saved,
  changedSource,
}: {
  file: string
  before?: string
  text: string
  saved: string
  changedSource?: boolean
}): string {
  if (before === undefined) {
    return text
  }

  if (before === text) {
    const path = memoryPath({ file })

    return changedSource && text.includes(`Additional memory is in ${path}`)
      ? `Memory file ${path} changed outside the supplied excerpt; read it when needed.` : ''
  }

  const previous = scopedLines({ text: before })
  const current = scopedLines({ text })
  const omitted = extraLines({
    from: scopedLines({ text: `${memoryHeader({ file })}${sealedMemory({ text: saved })}` }),
    against: current,
  })
  const removed = extraLines({
    from: previous,
    against: [
      ...current,
      ...omitted,
    ],
  })
  const added = extraLines({
    from: current,
    against: previous,
  })

  if (removed.length === 0 && added.length === 0) {
    return ''
  }

  return [
    `Memory file ${memoryPath({ file })} changed:`,
    ...removed.map(({
      text,
      section,
    }) => section ? `Removed from ${section}: ${text}` : `Removed: ${text}`),
    ...added.map(({
      text,
      section,
    }) => section ? `Added under ${section}: ${text}` : `Added: ${text}`),
  ].join('\n')
}
