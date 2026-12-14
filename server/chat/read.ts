import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { TitanError } from '#store/errors.ts'
import { chatLogPath, outputsPath, type ChatKind, type ChatLine } from './log.ts'

const CHUNK = 64 * 1024
export const CHAT_PAGE = 50
const CHAT_PAGE_MAX = 500

export interface ChatQuery {
  titanId: string
  // Lines numbered below this, newest first on the way back.
  before?: number
  // Lines numbered above this, oldest first.
  after?: number
  limit?: number
  kinds?: ChatKind[]
  text?: string
}

export interface ChatPage {
  lines: ChatLine[]
  // Pass as `before` for the next older page; absent at the start of the log.
  older?: number
  // Pass as `after` for the next newer page; absent at the end of the log.
  newer?: number
}

function readAt({
  fd,
  start,
  end,
}: {
  fd: number
  start: number
  end: number
}): Buffer {
  const buffer = Buffer.alloc(end - start)

  readSync(
    fd,
    buffer,
    0,
    buffer.length,
    start,
  )

  return buffer
}

const parse = ({ text }: { text: string }): ChatLine | undefined => {
  try {
    return JSON.parse(text) as ChatLine
  } catch {
    return undefined
  }
}

// The byte where the first line numbered at least n starts. Numbers grow down the file, so a halving search finds it.
function offsetOf({
  fd,
  size,
  n,
}: {
  fd: number
  size: number
  n: number
}): number {
  let low = 0
  let high = size

  while (high - low > CHUNK) {
    const middle = Math.floor((low + high) / 2)
    const window = readAt({
      fd,
      start: middle,
      end: Math.min(
        size,
        middle + CHUNK,
      ),
    })
    const newline = window.indexOf(10)
    const next = window.indexOf(
      10,
      newline + 1,
    )
    const found = newline < 0 || next < 0 ? undefined : parse({
      text: window.toString(
        'utf8',
        newline + 1,
        next,
      ),
    })

    if (!found || found.n >= n) {
      high = middle
    } else {
      low = middle + newline + 1
    }
  }

  // Lines are short, so the first one numbered n or more starts within a chunk past where the search ended.
  const window = readAt({
    fd,
    start: low,
    end: Math.min(
      size,
      high + CHUNK,
    ),
  })

  for (let start = 0; start < window.length;) {
    const end = window.indexOf(
      10,
      start,
    )

    if (end < 0) {
      break
    }

    const line = parse({
      text: window.toString(
        'utf8',
        start,
        end,
      ),
    })

    if (line && line.n >= n) {
      return low + start
    }

    start = end + 1
  }

  return size
}

export function readChat({
  titanId,
  before,
  after,
  limit = CHAT_PAGE,
  kinds,
  text,
}: ChatQuery): ChatPage {
  const wanted = Math.min(
    Math.max(
      limit,
      1,
    ),
    CHAT_PAGE_MAX,
  )
  const needle = text?.toLowerCase()
  const accept = ({ line }: { line: ChatLine }) => (!kinds || kinds.includes(line.kind))
    && (!needle || line.text.toLowerCase().includes(needle))
  let fd: number

  try {
    fd = openSync(
      chatLogPath({ titanId }),
      'r',
    )
  } catch {
    return { lines: [] }
  }

  try {
    const size = fstatSync(fd).size
    const lines: ChatLine[] = []

    if (after !== undefined) {
      let position = offsetOf({
        fd,
        size,
        n: after + 1,
      })
      let rest = ''

      while (position < size && lines.length < wanted) {
        const end = Math.min(
          size,
          position + CHUNK,
        )
        const parts = (rest + readAt({
          fd,
          start: position,
          end,
        }).toString('utf8')).split('\n')

        position = end
        rest = parts.pop() ?? ''

        for (const part of parts) {
          const line = parse({ text: part })

          if (line && line.n > after && accept({ line })) {
            lines.push(line)
          }

          if (lines.length === wanted) {
            break
          }
        }
      }

      const last = lines.at(-1)

      return {
        lines,
        older: lines[0]?.n,
        newer: last && last.n < lastNumber({
          fd,
          size,
        }) ? last.n : undefined,
      }
    }

    let end = before === undefined ? size : offsetOf({
      fd,
      size,
      n: before,
    })
    // The bytes of a line that began in an earlier chunk, joined to its end once that chunk is read.
    let carry = Buffer.alloc(0)

    while (end > 0 && lines.length < wanted) {
      const start = Math.max(
        0,
        end - CHUNK,
      )
      const joined = Buffer.concat([
        readAt({
          fd,
          start,
          end,
        }),
        carry,
      ])
      const newline = start === 0 ? -1 : joined.indexOf(10)
      const body = start === 0 ? joined : joined.subarray(newline + 1)

      carry = start === 0 ? Buffer.alloc(0) : joined.subarray(
        0,
        newline < 0 ? joined.length : newline,
      )
      end = start

      for (const part of (newline < 0 && start > 0 ? '' : body.toString('utf8')).split('\n')
        .reverse()) {
        const line = parse({ text: part })

        if (line && (before === undefined || line.n < before) && accept({ line })) {
          lines.unshift(line)
        }

        if (lines.length === wanted) {
          break
        }
      }
    }

    const first = lines[0]

    return {
      lines,
      older: first && lines.length === wanted && first.n > 1 ? first.n : undefined,
      newer: lines.at(-1)?.n,
    }
  } finally {
    closeSync(fd)
  }
}

function lastNumber({
  fd,
  size,
}: {
  fd: number
  size: number
}): number {
  const tail = readAt({
    fd,
    start: Math.max(
      0,
      size - CHUNK,
    ),
    end: size,
  }).toString('utf8')
    .trimEnd()
    .split('\n')

  return parse({ text: tail.at(-1) ?? '' })?.n ?? 0
}

// The whole text a line's pointer names.
export function expandChat({
  titanId,
  pointer,
}: {
  titanId: string
  pointer: string
}): string {
  const match = /^(\d{4}-\d{2}\.log)@(\d+)\+(\d+)$/.exec(pointer)

  if (!match) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Use a pointer as shown on a chat line: <YYYY-MM>.log@<offset>+<length>',
    })
  }

  let fd: number

  try {
    fd = openSync(
      outputsPath({
        titanId,
        file: match[1],
      }),
      'r',
    )
  } catch {
    throw new TitanError({
      code: 'NOT_FOUND',
      message: `No chat output file ${match[1]}`,
    })
  }

  try {
    const start = Number(match[2])
    const end = start + Number(match[3])

    if (end > fstatSync(fd).size) {
      throw new TitanError({
        code: 'NOT_FOUND',
        message: `The pointer ${pointer} is past the end of its file`,
      })
    }

    return JSON.parse(readAt({
      fd,
      start,
      end,
    }).toString('utf8')) as string
  } finally {
    closeSync(fd)
  }
}
