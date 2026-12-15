import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { TitanError } from '#store/errors.ts'
import { chatLogPath, outputsPath, parseChatLine, type ChatKind, type ChatLine } from './log.ts'

const CHUNK = 64 * 1024
const CHAT_PAGE = 50
const CHAT_PAGE_MAX = 500

export interface ChatQuery {
  titanId: string
  before?: number
  after?: number
  limit?: number
  kinds?: ChatKind[]
}

export interface ChatPage {
  lines: ChatLine[]
  older?: number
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

function* forwardLines({
  fd,
  size,
  start,
}: {
  fd: number
  size: number
  start: number
}) {
  let position = start
  let lineStart = start
  let rest = ''
  const decoder = new StringDecoder('utf8')

  while (position < size) {
    const end = Math.min(
      size,
      position + CHUNK,
    )
    const bytes = readAt({
      fd,
      start: position,
      end,
    })
    let from = 0

    for (const part of (rest + decoder.write(bytes)).split('\n')) {
      const newline = bytes.indexOf(
        10,
        from,
      )

      if (newline < 0) {
        rest = part
        break
      }

      const line = parseChatLine({ text: part })

      if (line) {
        yield {
          line,
          offset: lineStart,
        }
      }

      from = newline + 1
      lineStart = position + from
    }

    position = end
  }

  const last = parseChatLine({ text: rest + decoder.end() })

  if (last) {
    yield {
      line: last,
      offset: lineStart,
    }
  }
}

function offsetOf({
  fd,
  size,
  reached,
}: {
  fd: number
  size: number
  reached({ line }: { line: ChatLine }): boolean
}): number {
  let low = 0
  let high = size

  while (high - low > CHUNK) {
    const middle = Math.floor((low + high) / 2)
    const probe = forwardLines({
      fd,
      size,
      start: middle,
    })
    const found = probe.next().value

    if (!found || reached({ line: found.line })) {
      high = middle
    } else {
      low = found.offset
    }
  }

  for (const {
    line,
    offset,
  } of forwardLines({
      fd,
      size,
      start: low,
    })) {
    if (reached({ line })) {
      return offset
    }
  }

  return size
}

// The number of the first line timed at or after a moment, which a page of earlier lines stops before; the log is in time order
// but for entries that landed a little late, so this finds the place to start reading, not an exact boundary.
export function lineAtOrAfter({
  titanId,
  at,
}: {
  titanId: string
  at: string
}): number | undefined {
  let fd: number

  try {
    fd = openSync(
      chatLogPath({ titanId }),
      'r',
    )
  } catch {
    return undefined
  }

  try {
    const size = fstatSync(fd).size
    const start = offsetOf({
      fd,
      size,
      reached: ({ line }) => line.at >= at,
    })

    return forwardLines({
      fd,
      size,
      start,
    }).next().value?.line.n
  } finally {
    closeSync(fd)
  }
}

export function readChat({
  titanId,
  before,
  after,
  limit = CHAT_PAGE,
  kinds,
}: ChatQuery): ChatPage {
  const wanted = Math.min(
    Math.max(
      limit,
      1,
    ),
    CHAT_PAGE_MAX,
  )
  const accept = ({ line }: { line: ChatLine }) => (!kinds || kinds.includes(line.kind))
  let fd: number

  try {
    fd = openSync(
      chatLogPath({ titanId }),
      'r',
    )
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { lines: [] }
    }

    throw error
  }

  try {
    const size = fstatSync(fd).size
    const lines: ChatLine[] = []

    if (after !== undefined) {
      const start = after === 0 ? 0 : offsetOf({
        fd,
        size,
        reached: ({ line }) => line.n >= after + 1,
      })
      let newer: number | undefined

      for (const { line } of forwardLines({
        fd,
        size,
        start,
      })) {
        if (!accept({ line })) {
          continue
        }

        if (lines.length === wanted) {
          newer = lines.at(-1)?.n
          break
        }

        lines.push(line)
      }

      return {
        lines,
        older: lines[0]?.n,
        newer,
      }
    }

    let end = before === undefined ? size : offsetOf({
      fd,
      size,
      reached: ({ line }) => line.n >= before,
    })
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
      end = start
      const newline = start === 0 ? -1 : joined.indexOf(10)

      if (start > 0 && newline < 0) {
        carry = joined
        continue
      }

      carry = start === 0 ? Buffer.alloc(0) : joined.subarray(
        0,
        newline,
      )
      const body = joined.subarray(newline + 1).toString('utf8')

      for (const part of body.split('\n').reverse()) {
        const line = parseChatLine({ text: part })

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

const POINTER = /^(\d{4}-\d{2}\.log)@(\d+)\+(\d+)$/

function pointerParts({ pointer }: { pointer: string }) {
  const match = POINTER.exec(pointer)

  if (!match) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Use a pointer as shown on a chat line: <YYYY-MM>.log@<offset>+<length>',
    })
  }

  return {
    file: match[1],
    start: Number(match[2]),
    length: Number(match[3]),
  }
}

function openOutput({
  titanId,
  file,
}: {
  titanId: string
  file: string
}): number {
  try {
    return openSync(
      outputsPath({
        titanId,
        file,
      }),
      'r',
    )
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new TitanError({
        code: 'NOT_FOUND',
        message: `No chat output file ${file}`,
      })
    }

    throw error
  }
}

function textAt({
  fd,
  pointer,
}: {
  fd: number
  pointer: string
}): string {
  const {
    start,
    length,
  } = pointerParts({ pointer })
  const end = start + length

  if (end > fstatSync(fd).size) {
    throw new TitanError({
      code: 'NOT_FOUND',
      message: `The pointer ${pointer} is past the end of its file`,
    })
  }

  const body = readAt({
    fd,
    start,
    end,
  }).toString('utf8')

  try {
    const text: unknown = JSON.parse(body)

    if (typeof text === 'string') {
      return text
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
  }

  throw new TitanError({
    code: 'VALIDATION_ERROR',
    message: `The pointer ${pointer} does not name chat text`,
  })
}

// The whole text each pointer names, opening each output file once.
export function expandChats({
  titanId,
  pointers,
}: {
  titanId: string
  pointers: string[]
}): Map<string, string> {
  const files = new Map<string, number>()
  const texts = new Map<string, string>()

  try {
    for (const pointer of pointers) {
      const { file } = pointerParts({ pointer })
      let fd = files.get(file)

      if (fd === undefined) {
        fd = openOutput({
          titanId,
          file,
        })
        files.set(
          file,
          fd,
        )
      }

      texts.set(
        pointer,
        textAt({
          fd,
          pointer,
        }),
      )
    }
  } finally {
    for (const fd of files.values()) {
      closeSync(fd)
    }
  }

  return texts
}

export function expandChat({
  titanId,
  pointer,
}: {
  titanId: string
  pointer: string
}): string {
  return expandChats({
    titanId,
    pointers: [pointer],
  }).get(pointer)!
}
