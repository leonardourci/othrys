import { closeSync, fstatSync, openSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { TitanError } from '#store/errors.ts'
import { chatDir, chatLogPath, outputsPath, outputPointer, parseChatLine, readAt, type ChatKind, type ChatLine } from './log.ts'

const CHUNK = 64 * 1024
const CHAT_PAGE = 50
const CHAT_PAGE_MAX = 500
const MESSAGE_KINDS: ChatKind[] = [
  'owner',
  'agent',
]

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
      chatLogPath({ dir: chatDir({ titanId }) }),
      'r',
    )
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }

    throw error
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
  const countMessages = kinds === undefined || kinds.some(kind => MESSAGE_KINDS.includes(kind))
  let fd: number

  try {
    fd = openSync(
      chatLogPath({ dir: chatDir({ titanId }) }),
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
    let count = 0

    function addToPage({ line }: { line: ChatLine }): boolean {
      if (!countMessages || MESSAGE_KINDS.includes(line.kind)) {
        if (count === wanted) {
          return false
        }

        count += 1
      }

      lines.push(line)

      return true
    }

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

        if (!addToPage({ line })) {
          newer = lines.at(-1)?.n
          break
        }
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
    let older: number | undefined

    while (end > 0 && older === undefined) {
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

        if (!line || (before !== undefined && line.n >= before) || !accept({ line })) {
          continue
        }

        if (!addToPage({ line })) {
          older = lines.at(-1)?.n
          break
        }
      }
    }

    lines.reverse()

    return {
      lines,
      older,
      newer: lines.at(-1)?.n,
    }
  } finally {
    closeSync(fd)
  }
}

function pointerParts({ pointer }: { pointer: string }) {
  const parts = outputPointer({ pointer })

  if (!parts) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Use a pointer as shown on a chat line: <YYYY-MM>.log@<offset>+<length>',
    })
  }

  return parts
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
        dir: chatDir({ titanId }),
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
  start,
  length,
}: {
  fd: number
  pointer: string
  start: number
  length: number
}): string {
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

export function expandChat({
  titanId,
  pointer,
}: {
  titanId: string
  pointer: string
}): string {
  const parts = pointerParts({ pointer })
  const fd = openOutput({
    titanId,
    file: parts.file,
  })

  try {
    return textAt({
      fd,
      pointer,
      ...parts,
    })
  } finally {
    closeSync(fd)
  }
}
