import { openSync, fstatSync, readSync, closeSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { fileIdentity } from '#store/file-identity.ts'

const UUID_CHUNK_BYTES = 1024 * 1024
const NEWLINE = 10

export interface TranscriptRead {
  size: number
  identity: string
  // A replaced or truncated file restarts the cursor.
  reset: boolean
  lines: {
    pos: number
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

  const collect = ({ lines }: { lines: Buffer }) => {
    for (const line of lines.toString('utf8').split('\n')) {
      try {
        const { uuid } = JSON.parse(line) as { uuid?: unknown }

        if (typeof uuid === 'string') {
          uuids.add(uuid)
        }
      } catch {
        // A blank or partial line holds no record.
      }
    }
  }

  try {
    const chunk = Buffer.alloc(UUID_CHUNK_BYTES)
    let unfinished: Buffer = Buffer.alloc(0)
    let position = 0

    for (;;) {
      const { bytesRead } = await file.read(
        chunk,
        0,
        UUID_CHUNK_BYTES,
        position,
      )

      if (bytesRead === 0) {
        collect({ lines: unfinished })

        return uuids
      }

      position += bytesRead
      const read = Buffer.concat([
        unfinished,
        chunk.subarray(
          0,
          bytesRead,
        ),
      ])
      const end = read.lastIndexOf(NEWLINE)

      if (end === -1) {
        unfinished = read

        continue
      }

      collect({
        lines: read.subarray(
          0,
          end,
        ),
      })
      unfinished = read.subarray(end + 1)
    }
  } finally {
    await file.close()
  }
}
