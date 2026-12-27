import { readdirSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fieldsOf, onlyLacksChecks, readFields, textOf } from './json-fields.ts'
import { questionsOf, type OpenQuestions } from './open-questions.ts'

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

function runFolders({ folder }: { folder: string }): string[] {
  try {
    return readdirSync(folder)
  } catch (error) {
    if ([
      'ENOENT',
      'ENOTDIR',
    ].includes((error as NodeJS.ErrnoException).code ?? '')) {
      return []
    }

    throw error
  }
}

export function runsIn({
  checkout,
  known,
}: {
  checkout: string
  known: KnownRuns
}): DeslopRun[] {
  const folder = join(
    checkout,
    '.deslop',
    'runs',
  )

  return runFolders({ folder }).flatMap(id => {
    const path = join(
      folder,
      id,
      'run.json',
    )
    const changedAt = statSync(
      path,
      { throwIfNoEntry: false },
    )?.mtimeMs

    if (changedAt === undefined) {
      return []
    }

    const before = known.get(path)
    const run = before?.changedAt === changedAt ? before.run : readRun({
      path,
      checkout,
    })
    known.set(
      path,
      {
        changedAt,
        run,
      },
    )

    return run ? [run] : []
  })
}
