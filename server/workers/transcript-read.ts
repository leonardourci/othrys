import { openSync, fstatSync, readSync, closeSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { fileIdentity } from '#store/file-identity.ts'

const UUID_CHUNK_BYTES = 1024 * 1024
const NEWLINE = 10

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
