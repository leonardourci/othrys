import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fieldsOf, listOf, onlyLacksChecks, readFields, textOf } from './json-fields.ts'
import { questionsOf, type OpenQuestions } from './open-questions.ts'
import { changedAt, namesIn } from './read-folder.ts'

const RECORD_FILE = /^\d{4}-\d{2}-\d{2}-.+\.json$/
const ENDINGS = [
  'passed',
  'failed',
  'pending',
] as const

export interface RecordedCheck {
  name: string
  state: 'passed' | 'failed' | 'pending'
  failure?: string
}

export interface ReviewRecord {
  path: string
  id?: string
  number?: number
  head?: string
  ending: (typeof ENDINGS)[number] | 'stopped'
  startedAt?: string
  error?: string
  questions?: OpenQuestions
  findings: string
  checks: RecordedCheck[]
}

export type KnownRecords = Map<string, {
  changedAt: number
  record: ReviewRecord
}>

const repositoryReviews = ({ repository }: { repository: string }) => join(
  homedir(),
  '.deslop',
  'repos',
  repository,
  'reviews',
)

export const reviewsFolder = ({
  repository,
  branch,
}: {
  repository: string
  branch: string
}) => join(
  repositoryReviews({ repository }),
  encodeURIComponent(branch),
)

function checkState({
  ok,
  pending,
}: Record<string, unknown>): RecordedCheck['state'] {
  if (pending) {
    return 'pending'
  }

  return ok === true ? 'passed' : 'failed'
}

function failureOf({ failures }: Record<string, unknown>): string | undefined {
  const first = fieldsOf({ value: listOf({ value: failures })[0] })

  return textOf({ value: first.excerpt }) ?? textOf({ value: first.message })
}

function checksOf({ value }: { value: unknown }): RecordedCheck[] {
  const lastResultOfEachCheck = new Map<string, RecordedCheck>()

  for (const item of listOf({ value })) {
    const check = fieldsOf({ value: item })
    const name = textOf({ value: check.name })

    if (name) {
      lastResultOfEachCheck.set(
        name,
        {
          name,
          state: checkState(check),
          failure: failureOf(check),
        },
      )
    }
  }

  return [...lastResultOfEachCheck.values()]
}

export function readReviewRecord({ path }: { path: string }): ReviewRecord {
  const fields = readFields({ path })
  const ending = ENDINGS.find(known => known === fields.verdict) ?? 'stopped'

  return {
    path,
    id: textOf({ value: fields.id }),
    number: typeof fields.pr === 'number' ? fields.pr : undefined,
    head: textOf({ value: fields.head }),
    ending: onlyLacksChecks(fields) ? 'pending' : ending,
    startedAt: textOf({ value: fields.date }),
    error: textOf({ value: fieldsOf({ value: fields.error }).message }),
    questions: questionsOf({ value: fields.questions }),
    findings: textOf({ value: fields.findings }) ?? '',
    checks: checksOf({ value: fields.checks }),
  }
}

async function recordFiles({ folder }: { folder: string }): Promise<string[]> {
  const names = await namesIn({ folder })

  return names
    .filter(name => RECORD_FILE.test(name))
    .map(name => join(
      folder,
      name,
    ))
}

async function branchFolders({ root }: { root: string }): Promise<string[]> {
  const names = await namesIn({ folder: root })

  return names.map(name => join(
    root,
    name,
  ))
}

export interface FinishedRecord extends ReviewRecord {
  id: string
  startedAt: string
  endedAt: string
}

function finishedRecord({
  record,
  changed,
}: {
  record: ReviewRecord
  changed: number
}): FinishedRecord | undefined {
  const {
    id,
    startedAt,
  } = record

  return id && startedAt ? {
    ...record,
    id,
    startedAt,
    endedAt: new Date(changed).toISOString(),
  } : undefined
}

async function knownRecord({
  path,
  known,
}: {
  path: string
  known: KnownRecords
}): Promise<FinishedRecord | undefined> {
  const changed = await changedAt({ path }) ?? 0
  const before = known.get(path)
  const record = before?.changedAt === changed ? before.record : readReviewRecord({ path })
  known.set(
    path,
    {
      changedAt: changed,
      record,
    },
  )

  return finishedRecord({
    record,
    changed,
  })
}

export async function finishedRecords({
  folder,
  known = new Map(),
}: {
  folder: string
  known?: KnownRecords
}): Promise<FinishedRecord[]> {
  const paths = await recordFiles({ folder })
  const records = await Promise.all(paths.map(path => knownRecord({
    path,
    known,
  })))

  return records
    .filter(record => record !== undefined)
    .toSorted((
      a,
      b,
    ) => b.startedAt.localeCompare(a.startedAt))
}

const NEWEST_BRANCHES = 5

async function newestFirst({ paths }: { paths: string[] }) {
  const changes = await Promise.all(paths.map(async path => ({
    path,
    changed: await stat(path).then(
      ({ mtimeMs }) => mtimeMs,
      () => 0,
    ),
  })))

  return changes.toSorted((
    a,
    b,
  ) => b.changed - a.changed)
}

export async function newestRecord({
  repository,
}: { repository: string }): Promise<FinishedRecord | undefined> {
  const folders = await newestFirst({
    paths: await branchFolders({ root: repositoryReviews({ repository }) }),
  })
  const newestFolders = folders.slice(
    0,
    NEWEST_BRANCHES,
  )
  const filesByBranch = await Promise.all(
    newestFolders.map(({ path }) => recordFiles({ folder: path })),
  )
  const files = await newestFirst({ paths: filesByBranch.flat() })

  for (const {
    path,
    changed,
  } of files) {
    const finished = finishedRecord({
      record: readReviewRecord({ path }),
      changed,
    })

    if (finished) {
      return finished
    }
  }

  return undefined
}
