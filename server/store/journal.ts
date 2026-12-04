import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { privateDir, writeDurably } from './storage.ts'

// Appends one entry as a durable line, or creates an empty journal when there is none.
export function appendJournal({
  path,
  entry,
}: {
  path: string
  entry?: unknown
}): void {
  privateDir({ dir: dirname(path) })
  // A torn last line keeps its own line, so the new entry is never glued onto it.
  const torn = existsSync(path) && statSync(path).size > 0 && !readFileSync(
    path,
    'utf8',
  ).endsWith('\n')
  const line = entry === undefined ? '' : `${JSON.stringify(entry)}\n`
  writeDurably({
    path,
    data: `${torn ? '\n' : ''}${line}`,
    flag: 'a',
  })
}
