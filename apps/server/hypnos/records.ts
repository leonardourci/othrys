import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { appendJournal } from '#store/journal.ts'
import { TitanError } from '#store/errors.ts'
import type { Meta } from '#cli/command-meta.ts'
import type { Night } from './model.ts'
import { hypnosDir } from './paths.ts'

const recordSchema = z.object({
  v: z.literal(1),
  id: z.string().min(1),
  nightId: z.uuid(),
  kind: z.enum([
    'decision',
    'result',
  ]),
  taskId: z.string(),
  titanId: z.string(),
  actor: z.string(),
  at: z.iso.datetime(),
  instructionVersion: z.number().int()
    .positive(),
  summary: z.string(),
  why: z.string().optional(),
  effect: z.string().optional(),
  alternatives: z.string().optional(),
  state: z.string().optional(),
  proof: z.string().optional(),
}).strict()

export type NightRecord = z.infer<typeof recordSchema>
export type RecordContent = Pick<NightRecord, 'kind' | 'summary' | 'why' | 'effect' | 'alternatives' | 'state' | 'proof'>

const recordsPath = ({ night }: { night: Night }) => join(
  hypnosDir(),
  night.folder,
  'records.log',
)

export function readRecords({ night }: { night: Night }): {
  records: NightRecord[]
  recordState: 'readable' | 'unreadable'
  warnings: string[]
} {
  const path = recordsPath({ night })
  const records: NightRecord[] = []
  const warnings: string[] = []

  if (!existsSync(path)) {
    return {
      records,
      recordState: 'readable',
      warnings,
    }
  }

  let text: string

  try {
    text = readFileSync(
      path,
      'utf8',
    )
  } catch {
    return {
      records,
      recordState: 'unreadable',
      warnings: [`Cannot read ${path}`],
    }
  }

  const ids = new Set<string>()

  for (const [
    index,
    line,
  ] of text.split('\n').entries()) {
    if (!line.trim()) {
      continue
    }

    try {
      const record = recordSchema.parse(JSON.parse(line))

      if (record.nightId !== night.id || ids.has(record.id)) {
        throw new Error('Record identity differs or repeats')
      }

      ids.add(record.id)
      records.push(record)
    } catch {
      warnings.push(`Unreadable record in ${path} at line ${index + 1}; the file was left unchanged`)
    }
  }

  return {
    records,
    recordState: warnings.length ? 'unreadable' : 'readable',
    warnings,
  }
}

export function recordGaps({ record }: { record: RecordContent }): string[] {
  const gaps: string[] = []

  if (!record.summary.trim()) {
    gaps.push(record.kind === 'decision' ? 'decision' : 'result')
  }

  if (record.kind === 'decision') {
    for (const field of [
      'why',
      'effect',
      'alternatives',
    ] as const) {
      if (!record[field]?.trim()) {
        gaps.push(field)
      }
    }
  } else if (!record.proof?.trim()) {
    gaps.push('proof')
  }

  return gaps
}

const contentOf = ({ record }: { record: NightRecord }): RecordContent => ({
  kind: record.kind,
  summary: record.summary,
  why: record.why,
  effect: record.effect,
  alternatives: record.alternatives,
  state: record.state,
  proof: record.proof,
})

export function saveRecord({
  night,
  taskId,
  titanId,
  meta,
  content,
}: {
  night: Night
  taskId: string
  titanId: string
  meta: Meta
  content: RecordContent
}) {
  const history = readRecords({ night })

  if (history.recordState === 'unreadable') {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: history.warnings.join('\n'),
    })
  }

  const previous = meta.id ? history.records.find(record => record.id === meta.id) : undefined
  const normalized: RecordContent = {
    kind: content.kind,
    summary: content.summary,
    why: content.why,
    effect: content.effect,
    alternatives: content.alternatives,
    state: content.state,
    proof: content.proof,
  }

  if (previous && (previous.taskId !== taskId || !isDeepStrictEqual(
    contentOf({ record: previous }),
    normalized,
  ))) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'This report ID already records different content; use a new event ID for a new report',
    })
  }

  const record: NightRecord = previous ?? recordSchema.parse({
    v: 1,
    id: meta.id ?? randomUUID(),
    nightId: night.id,
    taskId,
    titanId,
    at: meta.at,
    actor: meta.actor,
    instructionVersion: night.instructionVersion,
    ...content,
  })

  if (!previous) {
    appendJournal({
      path: recordsPath({ night }),
      entry: record,
    })
  }

  return {
    saved: true,
    duplicate: previous !== undefined,
    night: night.id,
    record,
    gaps: recordGaps({ record }),
  }
}
