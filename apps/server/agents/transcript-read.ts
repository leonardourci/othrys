import { openSync, fstatSync, readSync, closeSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { fileIdentity } from '#store/file-identity.ts'

const UUID_CHUNK_BYTES = 1024 * 1024

export interface TranscriptRead {
  size: number
  identity: string
  // A replaced or truncated file restarts the cursor.
  reset: boolean
  lines: {
    pos: number
    end: number
    record: unknown
  }[]
  end: number
}

// ponytail: reads the unread tail in one buffer; stream it if transcripts grow past memory.
export function readTranscript({
  cursor,
  through,
  maxBytes,
}: {
  cursor: {
    source: string
    identity: string
    pos: number
  }
  through?: number
  maxBytes?: number
}): TranscriptRead | null {
  let fd: number

  try {
    fd = openSync(
      cursor.source,
      'r',
    )
  } catch {
    return null
  }

  try {
    const stat = fstatSync(fd)
    const identity = fileIdentity({ stat })
    const replaced = cursor.identity !== '' && cursor.identity !== identity
    const truncated = stat.size < cursor.pos
    const reset = replaced || truncated
    const from = reset ? 0 : cursor.pos
    const admittedEnd = through ?? stat.size
    const available = Math.max(
      0,
      Math.min(
        stat.size,
        admittedEnd,
      ) - from,
    )
    let buf = Buffer.alloc(Math.min(
      available,
      maxBytes ?? available,
    ))
    readSync(
      fd,
      buf,
      0,
      buf.length,
      from,
    )

    // A batch can exceed its byte budget only to finish its first native record.
    while (!buf.includes(10) && buf.length < available) {
      buf = Buffer.alloc(Math.min(
        available,
        Math.max(
          1,
          buf.length * 2,
        ),
      ))
      readSync(
        fd,
        buf,
        0,
        buf.length,
        from,
      )
    }

    const complete = buf.lastIndexOf(10) + 1
    const lines: TranscriptRead['lines'] = []

    for (let start = 0; start < complete; ) {
      const end = buf.indexOf(
        10,
        start,
      )

      try {
        lines.push({
          pos: from + start,
          end: from + end + 1,
          record: JSON.parse(buf.toString(
            'utf8',
            start,
            end,
          )),
        })
      } catch {
        // Partial or invalid records have no readable transcript content.
      }

      start = end + 1
    }

    return {
      size: stat.size,
      identity,
      reset,
      lines,
      end: from + complete,
    }
  } finally {
    closeSync(fd)
  }
}

export async function recordedUuids({ path }: { path: string }): Promise<Set<string>> {
  const uuids = new Set<string>()
  let file

  try {
    file = await open(
      path,
      'r',
    )
  } catch {
    return uuids
  }

  try {
    const { size } = await file.stat()

    if (size === 0) {
      return uuids
    }

    const stream = file.createReadStream({
      autoClose: false,
      encoding: 'utf8',
      highWaterMark: UUID_CHUNK_BYTES,
      end: size - 1,
    })
    let unfinished = ''

    for await (const chunk of stream) {
      const lines = String(chunk).split('\n')
      lines[0] = unfinished + lines[0]
      unfinished = lines.pop() ?? ''

      for (const line of lines) {
        let record: unknown

        try {
          record = JSON.parse(line)
        } catch (error) {
          if (error instanceof SyntaxError) {
            continue
          }

          throw error
        }

        if (record && typeof record === 'object' && 'uuid' in record && typeof record.uuid === 'string') {
          uuids.add(record.uuid)
        }
      }
    }

    return uuids
  } finally {
    await file.close()
  }
}
