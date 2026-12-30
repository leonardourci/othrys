import { readFileSync, rmSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { copiesDir, copyReleased } from '#projects/copy-pool.ts'
import { canonical, within } from '#store/paths.ts'
import { replaceFile } from '#store/storage.ts'
import { doneSince } from '#tasks/delivery/model.ts'
import type { Card } from './model.ts'
import { HOUR_MS } from './retention-rules.ts'

export const IDLE_MS = 24 * HOUR_MS
const REMOVED_FILE = 'othrys-removed-packages.json'
const WORKTREE_GIT_DIR = /^gitdir: (.+)$/m

// What went from a copy while its card was idle, so Othrys puts it back before an agent starts in it.
export interface RemovedPackages {
  project: string
  // The folders to bring back, relative to the copy.
  folders: string[]
  // Since when the card was idle, saved once its cleanup ended, so a restart does not repeat it.
  idleSince?: string
  // What the next agent in the copy must hear, kept until it did.
  note?: string
}

export function copyAround({ folder }: { folder: string }): string | undefined {
  const pool = copiesDir()
  const path = canonical({ path: folder }) ?? folder
  const [name] = relative(
    pool,
    path,
  ).split(sep)

  return name && within({
    root: pool,
    path,
  }) ? join(
      pool,
      name,
    ) : undefined
}

// KEEP: the record lies with the copy's own Git data, so whoever works in the copy next finds it and it goes with the copy.
function recordPath({ copy }: { copy: string }): string | undefined {
  let link: string

  try {
    link = readFileSync(
      join(
        copy,
        '.git',
      ),
      'utf8',
    )
  } catch {
    return undefined
  }

  const gitDir = WORKTREE_GIT_DIR.exec(link)?.[1]

  return gitDir && join(
    resolve(
      copy,
      gitDir,
    ),
    REMOVED_FILE,
  )
}

export function removedPackages({ copy }: { copy: string }): RemovedPackages | undefined {
  const path = recordPath({ copy })

  if (!path) {
    return undefined
  }

  try {
    return JSON.parse(readFileSync(
      path,
      'utf8',
    )) as RemovedPackages
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  }
}

export function saveRemovedPackages({
  copy,
  removed,
}: {
  copy: string
  removed: RemovedPackages
}): void {
  const path = recordPath({ copy })

  if (!path) {
    throw new Error('the copy has no Git data to keep the record of its packages in')
  }

  replaceFile({
    path,
    text: JSON.stringify(removed),
  })
}

export function forgetRemovedPackages({ copy }: { copy: string }): void {
  const path = recordPath({ copy })

  if (path) {
    rmSync(
      path,
      { force: true },
    )
  }
}

// KEEP: only for agents Othrys runs, because nothing could put the packages back before an agent it does not start.
export function idleSince({ card }: { card: Card }): string | undefined {
  const { copy } = card
  const ownCopy = copy?.via === 'worktree' && !copyReleased({ copy })
  const working = (card.sessionActivity ?? card.activity) === 'working'

  if (!ownCopy || card.agent?.host !== 'othrys' || working || doneSince({ card })) {
    return undefined
  }

  return [
    card.launch?.at,
    card.turnStartedAt,
    card.turnEndedAt,
  ].filter(at => at !== undefined).toSorted()
    .at(-1)
}

const removing = new Map<string, Promise<unknown>>()
const starting = new Map<string, Promise<unknown>>()

async function ended({ work }: { work?: Promise<unknown> }): Promise<void> {
  try {
    await work
  } catch {
    // Whoever started the work hears of its failure.
  }
}

// Takes one folder out of a copy; starts, settlements and handovers of the copy wait for its end.
export async function removingFrom<T>({
  copy,
  run,
}: {
  copy: string
  run(): Promise<T>
}): Promise<T> {
  const work = run()
  removing.set(
    copy,
    work,
  )

  try {
    return await work
  } finally {
    removing.delete(copy)
  }
}

export const removalEnded = ({ copy }: { copy: string }): Promise<void> =>
  ended({ work: removing.get(copy) })

export const agentStartsIn = ({ copy }: { copy: string }): boolean => starting.has(copy)

// Prepares a copy for an agent. No folder leaves it meanwhile, and a second start waits for the first.
export async function preparingCopy({
  copy,
  run,
}: {
  copy: string
  run(): Promise<void>
}): Promise<void> {
  const before = starting.get(copy)

  const prepare = async () => {
    await ended({ work: before })
    await removalEnded({ copy })
    await run()
  }

  const work = prepare()
  starting.set(
    copy,
    work,
  )

  try {
    await work
  } finally {
    if (starting.get(copy) === work) {
      starting.delete(copy)
    }
  }
}
