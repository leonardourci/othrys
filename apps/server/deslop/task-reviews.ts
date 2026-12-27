import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Card } from '#tasks/model.ts'
import { tempFolderPath } from '#tasks/temp-folder.ts'
import type { Review } from './review.ts'
import { readReviewRecord, readRun, runsIn, type DeslopRun, type KnownRuns } from './run-file.ts'
import { runProcessGone } from './run-process.ts'

interface ReviewReader {
  runs: KnownRuns
  confirmed: Set<string>
  ended: Map<string, Review>
}

export const createReviewReader = (): ReviewReader => ({
  runs: new Map(),
  confirmed: new Set(),
  ended: new Map(),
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
  return processGone && readRun({ path: run.path })?.status === 'running'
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
  const seenAlive = reader.confirmed.has(run.id)
  const record = readReviewRecord({ path: run.record })
  const review: Review = {
    run: run.id,
    repository: run.repository,
    branch: run.branch,
    number: record.number,
    state: gone ? 'stopped' : run.status,
    gone,
    goneAt: gone && seenAlive ? new Date().toISOString() : undefined,
    step: run.step,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    head: record.head ?? run.head,
    record: run.record,
    failure: record.failedChecks.join(', ') || run.error?.split('\n')[0],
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

  return Promise.all(runs.map(run => reviewOf({
    run,
    reader,
  })))
}
