import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const RUN_STATUSES = [
  'running',
  'passed',
  'failed',
  'stopped',
  'pending',
] as const

type RunStatus = (typeof RUN_STATUSES)[number]

export interface OpenQuestions {
  open: number
  blockers: number
  file: string
}

export interface DeslopRun {
  path: string
  id: string
  pid: number
  status: RunStatus
  step: string
  startedAt: string
  updatedAt: string
  // The folder deslop keeps this repository's reviews in, such as owner--name.
  repository: string
  branch: string
  head?: string
  record: string
  error?: string
  questions?: OpenQuestions
}

interface ReviewRecord {
  number?: number
  head?: string
  failedChecks: string[]
}

export type KnownRuns = Map<string, {
  changedAt: number
  run?: DeslopRun
}>

type Fields = Record<string, unknown>

const fieldsOf = ({ value }: { value: unknown }): Fields =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {}

const textOf = ({ value }: { value: unknown }): string | undefined =>
  typeof value === 'string' && value ? value : undefined

function readFields({ path }: { path: string }): Fields {
  try {
    return fieldsOf({
      value: JSON.parse(readFileSync(
        path,
        'utf8',
      )),
    })
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'

    // KEEP: deslop creates its review file empty and fills it when the run ends.
    if (missing || error instanceof SyntaxError) {
      return {}
    }

    throw error
  }
}

function questionsOf({ value }: { value: unknown }): OpenQuestions | undefined {
  const {
    open,
    blockers,
    file,
  } = fieldsOf({ value })

  if (typeof open !== 'number' || typeof blockers !== 'number' || typeof file !== 'string' || open === 0) {
    return undefined
  }

  return {
    open,
    blockers,
    file,
  }
}

export function readRun({ path }: { path: string }): DeslopRun | undefined {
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
    id,
    pid: fields.pid,
    status,
    step,
    startedAt,
    updatedAt,
    repository: basename(dirname(dirname(branchFolder))),
    // Versions of deslop up to 0.7 name the branch only in the path of the review file.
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

// Every run deslop started in this checkout. A run file that did not change since the last look is not read again.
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
    const run = before?.changedAt === changedAt ? before.run : readRun({ path })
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

export function readReviewRecord({ path }: { path: string }): ReviewRecord {
  const {
    pr,
    head,
    checks,
  } = readFields({ path })
  const results = new Map<string, boolean>()

  // A check that ran again after a fix is listed again; its last result counts.
  for (const check of Array.isArray(checks) ? checks : []) {
    const {
      name,
      ok,
    } = fieldsOf({ value: check })

    if (typeof name === 'string') {
      results.set(
        name,
        ok === true,
      )
    }
  }

  return {
    number: typeof pr === 'number' ? pr : undefined,
    head: textOf({ value: head }),
    failedChecks: [...results].flatMap(([
      name,
      ok,
    ]) => ok ? [] : [name]),
  }
}
