import { basename, dirname, join } from 'node:path'
import { fieldsOf, onlyLacksChecks, readFields, textOf } from './json-fields.ts'
import { questionsOf, type OpenQuestions } from './open-questions.ts'
import { changedAt, namesIn } from './read-folder.ts'

const RUN_STATUSES = [
  'running',
  'passed',
  'failed',
  'stopped',
  'pending',
] as const

type RunStatus = (typeof RUN_STATUSES)[number]

export interface DeslopRun {
  path: string
  checkout: string
  id: string
  pid: number
  status: RunStatus
  step: string
  startedAt: string
  updatedAt: string
  repository: string
  branch: string
  head?: string
  record: string
  error?: string
  questions?: OpenQuestions
}

export type KnownRuns = Map<string, {
  changedAt: number
  run?: DeslopRun
}>

export function readRun({
  path,
  checkout,
}: {
  path: string
  checkout: string
}): DeslopRun | undefined {
  const fields = readFields({ path })
  const status = RUN_STATUSES.find(known => known === fields.status)
  const id = textOf({ value: fields.id })
  const step = textOf({ value: fields.step })
  const startedAt = textOf({ value: fields.startedAt })
  const updatedAt = textOf({ value: fields.updatedAt })
  const record = textOf({ value: fields.record })

  if (!status || !id || !step || !startedAt || !updatedAt || !record || typeof fields.pid !== 'number') {
    return undefined
  }

  const branchFolder = dirname(record)

  return {
    path,
    checkout,
    id,
    pid: fields.pid,
    status: onlyLacksChecks(fields) ? 'pending' : status,
    step,
    startedAt,
    updatedAt,
    repository: basename(dirname(dirname(branchFolder))),
    // KEEP: versions of deslop up to 0.7 name the branch only in the path of the review file.
    branch: textOf({ value: fields.branch }) ?? decodeURIComponent(basename(branchFolder)),
    head: textOf({ value: fields.head }),
    record,
    error: textOf({ value: fieldsOf({ value: fields.error }).message }),
    questions: questionsOf({ value: fields.questions }),
  }
}

async function knownRun({
  path,
  checkout,
  known,
}: {
  path: string
  checkout: string
  known: KnownRuns
}): Promise<DeslopRun | undefined> {
  const changed = await changedAt({ path })

  if (changed === undefined) {
    return undefined
  }

  const before = known.get(path)
  const run = before?.changedAt === changed ? before.run : readRun({
    path,
    checkout,
  })
  known.set(
    path,
    {
      changedAt: changed,
      run,
    },
  )

  return run
}

export async function runsIn({
  checkout,
  known,
}: {
  checkout: string
  known: KnownRuns
}): Promise<DeslopRun[]> {
  const folder = join(
    checkout,
    '.deslop',
    'runs',
  )
  const ids = await namesIn({ folder })
  const runs = await Promise.all(ids.map(id => knownRun({
    path: join(
      folder,
      id,
      'run.json',
    ),
    checkout,
    known,
  })))

  return runs.filter(run => run !== undefined)
}
