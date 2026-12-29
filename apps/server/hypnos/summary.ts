import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { TitanError } from '#store/errors.ts'
import { privateDir, replaceFile, syncDirectory } from '#store/storage.ts'
import { nativeFacts } from './facts.ts'
import { readText } from './files.ts'
import type { HypnosPeriod } from './model.ts'
import type { HypnosHistoryReceipt, HypnosSummary, HypnosSummaryReceipt } from './page.ts'
import { periodDir, type PeriodLocation } from './paths.ts'
import { readRecords, reportsWithGaps } from './records.ts'

const header = '<!-- othrys-hypnos '
const trailer = ' -->'
const metadata = z.object({
  v: z.literal(1),
  actor: z.string(),
  at: z.iso.datetime(),
  source: z.string(),
  drawings: z.array(z.object({
    titanId: z.string(),
    taskId: z.string(),
    name: z.string(),
    title: z.string(),
    number: z.int().positive(),
    digest: z.string(),
    at: z.iso.datetime(),
  })),
  saves: z.array(z.object({
    id: z.string(),
    digest: z.string(),
  })).min(1),
})

export type SummaryInput = {
  titanId: string
  periodId: string
  actor: string
  id: string
  body: string
  expectedRevision: number
  source: string
}

const digestOf = ({ value }: { value: unknown }) => createHash('sha256').update(JSON.stringify(value))
  .digest('hex')

function saveDigest({
  actor,
  body,
  source,
  expectedRevision,
}: Pick<SummaryInput, 'actor' | 'body' | 'source' | 'expectedRevision'>) {
  return digestOf({
    value: {
      actor,
      body,
      source,
      expectedRevision,
    },
  })
}

function savedSummary({ ...location }: PeriodLocation): {
  summary: HypnosSummary | null
  saves: z.infer<typeof metadata>['saves']
} {
  const path = join(
    periodDir(location),
    'summary.md',
  )
  const file = readText({ path })

  if (!file && !existsSync(path)) {
    return {
      summary: null,
      saves: [],
    }
  }

  const split = file.indexOf('\n')
  const line = file.slice(
    0,
    split,
  )

  if (split < 0 || !line.startsWith(header) || !line.endsWith(trailer)) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: `Unreadable summary header in ${path}`,
    })
  }

  const {
    saves,
    actor,
    source,
    at,
    drawings,
  } = metadata.parse(JSON.parse(line.slice(
    header.length,
    -trailer.length,
  )))
  const summary: HypnosSummary = {
    actor,
    source,
    at,
    drawings,
    revision: saves.length,
    body: file.slice(split + 1),
  }

  if (saves.at(-1)?.digest !== saveDigest({
    ...summary,
    expectedRevision: summary.revision - 1,
  })) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: `Damaged summary in ${path}`,
    })
  }

  return {
    summary,
    saves,
  }
}

function readSummaryFile({
  warnings,
  ...location
}: PeriodLocation & { warnings: string[] }) {
  try {
    return savedSummary(location).summary
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof z.ZodError || error instanceof TitanError
      || error instanceof Error && 'code' in error)) {
      throw error
    }

    warnings.push(`The summary for ${location.period.id} could not be read. Its file has been preserved.`)

    return null
  }
}

export function summaryHistory({
  titanId,
  periods,
}: {
  titanId: string
  periods: HypnosPeriod[]
}): HypnosHistoryReceipt {
  return {
    titanId,
    periods: periods.map(period => {
      const warnings: string[] = []
      const saved = readSummaryFile({
        titanId,
        period,
        warnings,
      })
      const summary = saved && {
        actor: saved.actor,
        at: saved.at,
        revision: saved.revision,
        source: saved.source,
      }

      return {
        period,
        summary,
        warnings,
      }
    }),
  }
}

function evidence({ ...location }: PeriodLocation) {
  const native = nativeFacts(location)
  const {
    records,
    warnings,
  } = readRecords(location)
  const reports = reportsWithGaps({ records })
  const source = digestOf({
    value: {
      titanId: location.titanId,
      period: location.period,
      facts: native.facts,
      drawings: native.drawings,
      reports,
    },
  })

  return {
    ...native,
    source,
    reports,
    warnings: [
      ...native.warnings,
      ...warnings,
    ],
  }
}

export function summaryReceipt({ ...location }: PeriodLocation): HypnosSummaryReceipt {
  const current = evidence(location)
  const summary = readSummaryFile({
    ...location,
    warnings: current.warnings,
  })
  const hasEvidence = current.reports.length + current.facts.length > 0
  const behind = summary ? summary.source !== current.source : hasEvidence

  return {
    ...location,
    ...current,
    summary,
    behind,
  }
}

export function writeSummary({
  titanId,
  period,
  id,
  actor,
  source,
  expectedRevision,
  body,
}: SummaryInput & PeriodLocation) {
  const location = {
    titanId,
    period,
  }
  const { saves } = savedSummary(location)
  const digest = saveDigest({
    actor,
    body,
    source,
    expectedRevision,
  })
  const previous = saves.findIndex(saved => saved.id === id)
  const dir = periodDir(location)

  if (previous >= 0) {
    if (saves[previous]!.digest !== digest) {
      throw new TitanError({
        code: 'VALIDATION_ERROR',
        message: 'This summary ID already records different content. Use a new ID for a new revision.',
      })
    }

    syncDirectory({ dir })

    return {
      saved: true,
      duplicate: true,
      revision: previous + 1,
    }
  }

  const current = evidence(location)

  if (saves.length !== expectedRevision || current.source !== source) {
    throw new TitanError({
      code: 'REVISION_CONFLICT',
      message: 'The Hypnos facts or summary have changed.',
      help: [`Read othrys hypnos --summary --period ${period.id} again before revising the summary.`],
    })
  }

  saves.push({
    id,
    digest,
  })
  const meta = {
    v: 1,
    actor,
    at: new Date().toISOString(),
    source,
    drawings: current.drawings,
    saves,
  }
  const encoded = JSON.stringify(meta).replaceAll(
    '>',
    '\\u003e',
  )
  privateDir({
    dir,
    durable: true,
  })
  replaceFile({
    path: join(
      dir,
      'summary.md',
    ),
    text: `${header}${encoded}${trailer}\n${body}`,
  })

  return {
    saved: true,
    duplicate: false,
    revision: saves.length,
  }
}
