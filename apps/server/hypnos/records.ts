import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import type { Meta } from '#cli/command-meta.ts'
import { TitanError } from '#store/errors.ts'
import { appendJournal } from '#store/journal.ts'
import { othrysHome } from '#store/paths.ts'
import { loadTitan } from '#store/store.ts'
import { privateDir, syncDirectory } from '#store/storage.ts'
import { indexedTaskOwner } from '#store/task-index.ts'
import { movedAway } from '#tasks/move-state.ts'
import { findCard } from '#tasks/push-rules.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { readText } from './files.ts'
import { periodDir, type PeriodLocation } from './paths.ts'

const content = z.object({
  kind: z.enum([
    'decision',
    'result',
  ]),
  summary: z.string(),
  why: z.string().optional(),
  effect: z.string().optional(),
  basis: z.string().optional(),
  alternatives: z.string().optional(),
  state: z.enum([
    'open',
    'done',
  ]).optional(),
  proof: z.string().optional(),
})

const recordSchema = content.extend({
  v: z.literal(1),
  id: z.string().min(1),
  periodId: z.uuid(),
  titanId: z.string(),
  taskId: z.string(),
  actor: z.string(),
  at: z.iso.datetime(),
  preferences: z.string().nullable(),
})

type Report = z.infer<typeof recordSchema>
export type HypnosReport = Report & { gaps: string[] }
export type ReportInput = {
  meta: Meta
  titanId: string
  task?: string
  periodId?: string
  report: z.infer<typeof content>
}

function taskOf({
  titanId,
  task,
}: Pick<ReportInput, 'titanId' | 'task'>) {
  if (!task || task === TITAN_CARD) {
    return TITAN_CARD
  }

  const { state } = loadTitan({ titanId })
  const local = state.cards[task] ?? state.cards[state.keys[task] ?? '']

  if (local) {
    return local.id
  }

  const ref = movedAway({
    state,
    ref: task,
  })?.id ?? task
  const owner = indexedTaskOwner({
    home: othrysHome(),
    task: ref,
  }) ?? titanId

  return findCard({
    state: loadTitan({ titanId: owner }).state,
    ref,
  }).id
}

const fields = {
  decision: [
    'why',
    'basis',
    'effect',
    'alternatives',
  ],
  result: [
    'state',
    'proof',
  ],
} as const

const gapsOf = ({ record }: { record: Report }) => {
  const gaps: string[] = record.summary.trim() ? [] : [record.kind]

  for (const field of fields[record.kind]) {
    if (!record[field]?.trim()) {
      gaps.push(field)
    }
  }

  return gaps
}

export const recordsPath = ({ ...location }: PeriodLocation) => join(
  periodDir(location),
  'records.log',
)

export function readRecords({
  titanId,
  period,
}: PeriodLocation) {
  const path = recordsPath({
    titanId,
    period,
  })
  const records: Report[] = []
  const warnings: string[] = []
  const ids = new Set<string>()
  const lines = readText({ path }).split('\n')

  for (const [
    index,
    line,
  ] of lines.entries()) {
    if (!line.trim()) {
      continue
    }

    try {
      const record = recordSchema.safeParse(JSON.parse(line)).data

      if (record && record.titanId === titanId && record.periodId === period.id
        && !ids.has(record.id)) {
        ids.add(record.id)
        records.push(record)
        continue
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        throw error
      }
    }

    warnings.push(`Unreadable record in ${path} at line ${index + 1}. The original line is retained.`)
  }

  return {
    records,
    warnings,
  }
}

export function reportsWithGaps({ records }: { records: Report[] }): HypnosReport[] {
  return records.map(record => ({
    ...record,
    gaps: gapsOf({ record }),
  }))
}

export function saveReport({
  titanId,
  period,
  task,
  meta,
  report,
  preferences,
}: ReportInput & PeriodLocation & { preferences: string | null }) {
  const location = {
    titanId,
    period,
  }
  const {
    records,
    warnings,
  } = readRecords(location)
  const taskId = taskOf({
    titanId,
    task,
  })
  const previous = records.find(record => record.id === meta.id)

  if (previous && (previous.taskId !== taskId || previous.actor !== meta.actor
    || content.keyof().options.some(field => previous[field] !== report[field]))) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'This report ID already records different content. Use a new event ID for a new report.',
    })
  }

  const record = previous ?? recordSchema.parse({
    ...report,
    v: 1,
    id: meta.id ?? randomUUID(),
    periodId: period.id,
    taskId,
    titanId,
    actor: meta.actor,
    at: meta.at,
    preferences,
  })
  const dir = periodDir(location)
  privateDir({
    dir,
    durable: true,
  })
  appendJournal({
    path: recordsPath(location),
    entry: previous ? undefined : record,
  })
  syncDirectory({ dir })

  return {
    saved: true,
    duplicate: previous !== undefined,
    record,
    gaps: gapsOf({ record }),
    warnings,
  }
}
