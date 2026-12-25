import { setTimeout as sleep } from 'node:timers/promises'
import { askRuns, type MachineRun } from './vitals.ts'

const NEWEST_WITHIN_MS = 100
const ALL_AGAIN_MS = 10 * 60_000
const STILL_RUNS_MS = 2 * 60_000

interface Span {
  from: number
  to: number
}

interface Kept extends Span {
  allAt: number
  runs: Map<string, MachineRun>
}

const kept = new Map<string, Kept>()

const timeText = ({ at }: { at: number }) => new Date(at).toISOString()

const isOwnTurn = ({ run }: { run: MachineRun }) => run.ref !== null && run.id?.startsWith(`${run.ref}@`) === true

async function readRuns({
  address,
  span,
  leaveOutOwnTurns,
}: {
  address: string
  span: Span
  leaveOutOwnTurns: boolean
}): Promise<[string, MachineRun][]> {
  const runs = await askRuns({
    address,
    from: timeText({ at: span.from }),
    to: timeText({ at: span.to }),
  })

  return runs.filter(run => !leaveOutOwnTurns || !isOwnTurn({ run }))
    .map(run => [
      run.id ?? `${run.name} ${run.from}`,
      run,
    ])
}

// Everything is read once, and again after a while because a machine can add older runs later; in between only what is new.
export async function runsOn({
  address,
  period,
  leaveOutOwnTurns,
}: {
  address: string
  period: Span
  leaveOutOwnTurns: boolean
}): Promise<MachineRun[]> {
  const now = Date.now()
  const known = kept.get(address)
  const covers = known !== undefined && period.from >= known.from

  const readAll = async () => {
    const span = {
      from: Math.min(
        period.from,
        known?.from ?? Infinity,
      ),
      to: now,
    }
    kept.set(
      address,
      {
        ...span,
        allAt: now,
        runs: new Map(await readRuns({
          address,
          span,
          leaveOutOwnTurns,
        })),
      },
    )
  }

  const readNew = async ({ before }: { before: Kept }) => {
    const news = await readRuns({
      address,
      span: {
        from: before.to,
        to: now,
      },
      leaveOutOwnTurns,
    })

    for (const [
      id,
      run,
    ] of news) {
      before.runs.set(
        id,
        run,
      )
    }

    before.to = now
  }

  if (covers) {
    const read = now - known.allAt > ALL_AGAIN_MS ? readAll() : readNew({ before: known })
    await Promise.race([
      read.catch(() => undefined),
      sleep(NEWEST_WITHIN_MS),
    ])
  } else {
    await readAll()
  }

  const {
    runs,
    to,
  } = kept.get(address)!
  const heardLately = now - to < STILL_RUNS_MS

  return [...runs.values()].map(run => run.ended || !heardLately ? run : {
    ...run,
    to: Math.max(
      run.to,
      period.to,
    ),
  }).filter(run => run.from < period.to && run.to > period.from)
}
