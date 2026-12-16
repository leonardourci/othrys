import { openSync, fstatSync, readSync, closeSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { fileIdentity } from '#store/file-identity.ts'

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

const UUID_FIELD = /"uuid":"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/gu
const UUID_CHUNK_BYTES = 1024 * 1024
// Longest match, so a field cut by a chunk edge is seen whole in the next chunk.
const UUID_FIELD_BYTES = 48

// The message uuids a transcript records, read in chunks that yield to the event loop between reads: a Titan's
// transcript passes 100 MB, and parsing it whole stopped every owner send behind it.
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
    const chunk = Buffer.alloc(UUID_CHUNK_BYTES)
    let carried = ''
    let position = 0

    for (;;) {
      const { bytesRead } = await file.read(
        chunk,
        0,
        UUID_CHUNK_BYTES,
        position,
      )

      if (bytesRead === 0) {
        return uuids
      }

      position += bytesRead
      const text = carried + chunk.toString(
        'latin1',
        0,
        bytesRead,
      )

      for (const [
        ,
        uuid,
      ] of text.matchAll(UUID_FIELD)) {
        uuids.add(uuid)
      }

      carried = text.slice(-UUID_FIELD_BYTES)
    }
  } finally {
    await file.close()
  }
}
