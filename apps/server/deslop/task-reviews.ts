import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { git } from '#projects/git.ts'
import type { Card } from '#tasks/model.ts'
import { tempFolderPath } from '#tasks/temp-folder.ts'
import { repositoryFolder, type Review } from './review.ts'
import { finishedRecords, readReviewRecord, reviewsFolder, type KnownRecords, type ReviewRecord } from './review-record.ts'
import { readRun, runsIn, type DeslopRun, type KnownRuns } from './run-file.ts'
import { runProcessGone } from './run-process.ts'

interface ReviewReader {
  runs: KnownRuns
  records: KnownRecords
  confirmed: Set<string>
  ended: Map<string, Review>
  heads: Map<string, string>
}

export const createReviewReader = (): ReviewReader => ({
  runs: new Map(),
  records: new Map(),
  confirmed: new Set(),
  ended: new Map(),
  heads: new Map(),
})

function foldersIn({ path }: { path: string }): string[] {
  try {
    return readdirSync(
      path,
      { withFileTypes: true },
    ).flatMap(entry => entry.isDirectory() ? [
      join(
        path,
        entry.name,
      ),
    ] : [])
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }

    throw error
  }
}

function runsOf({
  card,
  known,
}: {
  card: Card
  known: KnownRuns
}): DeslopRun[] {
  const { copy } = card
  const branches = new Set([
    copy?.branch,
    ...(card.branches ?? []).map(({ branch }) => branch),
  ])
  // KEEP: a copy is used by one task after another, and the runs of the earlier ones stay in it.
  const inCopy = copy?.state === 'active' ? runsIn({
    checkout: copy.path,
    known,
  }).filter(run => branches.has(run.branch)) : []
  const inTempFolder = foldersIn({ path: tempFolderPath({ task: card.id }) })
    .flatMap(checkout => runsIn({
      checkout,
      known,
    }))

  return [
    ...inCopy,
    ...inTempFolder,
  ]
}

function newestPerBranch({ runs }: { runs: DeslopRun[] }): DeslopRun[] {
  const newest = new Map<string, DeslopRun>()
  const latestFirst = runs.toSorted((
    a,
    b,
  ) => b.startedAt.localeCompare(a.startedAt))

  for (const run of latestFirst) {
    const key = `${run.repository}\0${run.branch}`

    if (!newest.has(key)) {
      newest.set(
        key,
        run,
      )
    }
  }

  return [...newest.values()]
}

async function diedWhileRunning({
  run,
  confirmed,
}: {
  run: DeslopRun
  confirmed: Set<string>
}): Promise<boolean> {
  const processGone = run.status === 'running' && await runProcessGone({
    run,
    confirmed,
  })

  // KEEP: deslop may have written its result and ended since the file was read.
  return processGone && readRun(run)?.status === 'running'
}

function failureOf({
  record,
  error = record.error,
}: {
  record: ReviewRecord
  error?: string
}): string | undefined {
  const failed = record.checks.filter(({ state }) => state === 'failed').map(({ name }) => name)

  return failed.join(', ') || error?.split('\n')[0]
}

// KEEP: deslop up to 0.7 names the commit only once the run is over; until then it is where the branch stood when the run was first seen.
async function runningHead({
  run,
  heads,
}: {
  run: DeslopRun
  heads: Map<string, string>
}): Promise<string | undefined> {
  const known = heads.get(run.id)

  if (known) {
    return known
  }

  const branch = await git({
    cwd: run.checkout,
    args: [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/heads/${run.branch}`,
    ],
  })

  if (!branch.ok) {
    return undefined
  }

  heads.set(
    run.id,
    branch.out,
  )

  return branch.out
}

async function reviewOf({
  run,
  reader,
}: {
  run: DeslopRun
  reader: ReviewReader
}): Promise<Review> {
  const known = reader.ended.get(run.id)

  if (known?.updatedAt === run.updatedAt) {
    return known
  }

  const gone = await diedWhileRunning({
    run,
    confirmed: reader.confirmed,
  })
  const record = readReviewRecord({ path: run.record })
  const review: Review = {
    run: run.id,
    repository: run.repository,
    branch: run.branch,
    number: record.number,
    state: gone ? 'stopped' : run.status,
    gone,
    step: run.step,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    head: record.head ?? run.head ?? await runningHead({
      run,
      heads: reader.heads,
    }),
    record: run.record,
    failure: failureOf({
      record,
      error: run.error,
    }),
    questions: run.questions,
  }

  if (review.state !== 'running') {
    reader.ended.set(
      run.id,
      review,
    )
  }

  return review
}

// KEEP: the run file goes with its checkout, while the review file stays in the home.
function recordedReview({
  repository,
  branch,
  known,
}: {
  repository: string
  branch: string
  known: KnownRecords
}): Review | undefined {
  const [record] = finishedRecords({
    folder: reviewsFolder({
      repository,
      branch,
    }),
    known,
  })

  return record && {
    run: record.id,
    repository,
    branch,
    number: record.number,
    state: record.ending,
    gone: false,
    startedAt: record.startedAt,
    updatedAt: record.endedAt,
    head: record.head,
    record: record.path,
    failure: failureOf({ record }),
    questions: record.questions,
  }
}

export async function taskReviews({
  card,
  reader,
}: {
  card: Card
  reader: ReviewReader
}): Promise<Review[]> {
  const runs = newestPerBranch({
    runs: runsOf({
      card,
      known: reader.runs,
    }),
  })

  const reviews = await Promise.all(runs.map(run => reviewOf({
    run,
    reader,
  })))
  const recorded = (card.branches ?? []).flatMap(({
    repository: repo,
    branch,
  }) => {
    const repository = repositoryFolder({ repo })
    const hasRun = runs.some(run => run.repository === repository && run.branch === branch)
    const review = hasRun ? undefined : recordedReview({
      repository,
      branch,
      known: reader.records,
    })

    return review ? [review] : []
  })

  return [
    ...reviews,
    ...recorded,
  ].toSorted((
    a,
    b,
  ) => b.startedAt.localeCompare(a.startedAt))
}
