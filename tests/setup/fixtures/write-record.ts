import { randomUUID } from 'node:crypto'
import { renameSync, rmSync, writeFileSync } from 'node:fs'

export function writeRecord({
  file,
  content,
}: {
  file: string
  content: string
}) {
  const temporary = `${file}.${randomUUID()}.tmp`

  try {
    writeFileSync(
      temporary,
      content,
    )
    renameSync(
      temporary,
      file,
    )
  } finally {
    rmSync(
      temporary,
      { force: true },
    )
  }
}
