import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { appendJournal } from '#store/journal.ts'
import { privateDir, replaceFile, writeDurably, syncDirectory } from '#store/storage.ts'
import { modeEventSchema, type ModeEvent } from './model.ts'
import { hypnosDir } from './paths.ts'

export const modeFile = () => join(
  hypnosDir(),
  'mode.log',
)

export function readMode(): ModeEvent[] {
  const path = modeFile()

  const text = readText({ path })
  const lines = text.split('\n')

  if (text && !text.endsWith('\n')) {
    throw new Error('The saved Hypnos switch has an incomplete record')
  }

  return lines.filter(line => line.trim()).map(line => modeEventSchema.parse(JSON.parse(line)))
}

export function appendMode({ event }: { event: ModeEvent }): void {
  privateDir({
    dir: hypnosDir(),
    durable: true,
  })
  appendJournal({
    path: modeFile(),
    entry: event,
  })
  syncDirectory({ dir: hypnosDir() })
}

export function syncMode(): void {
  writeDurably({
    path: modeFile(),
    data: '',
    flag: 'a',
  })
  syncDirectory({ dir: hypnosDir() })
}

export const rulesFile = ({ titanId }: { titanId: string }) => join(
  hypnosDir(),
  titanId,
  'rules.md',
)

export function readRules({ titanId }: { titanId: string }): string {
  return readText({ path: rulesFile({ titanId }) })
}

export function readText({ path }: { path: string }): string {
  try {
    return readFileSync(
      path,
      'utf8',
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return ''
    }

    throw error
  }
}

export function saveRules({
  titanId,
  text,
}: {
  titanId: string
  text: string
}): void {
  privateDir({
    dir: hypnosDir(),
    durable: true,
  })
  privateDir({ dir: dirname(rulesFile({ titanId })) })
  replaceFile({
    path: rulesFile({ titanId }),
    text,
  })
  syncDirectory({ dir: hypnosDir() })
}

export function replaceDamagedMode({
  event,
  backup,
}: {
  event: ModeEvent
  backup: string
}): void {
  writeDurably({
    path: backup,
    data: readFileSync(modeFile()),
    flag: 'w',
  })
  syncDirectory({ dir: dirname(modeFile()) })
  replaceFile({
    path: modeFile(),
    text: `${JSON.stringify(event)}\n`,
  })
}
