import { randomUUID } from 'node:crypto'
import { readdir, rename } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import { programsInUse } from '#core/process-paths.ts'
import { candidates, folderInUse, leftoversIn, linksTo, REMOVING, runtimeFolder, type LeftoverKind } from './leftovers.ts'
import type { RunQuietly } from './run-quietly.ts'

const CLEANED_KINDS: LeftoverKind[] = [
  'packages',
  'build',
]

interface Cleaned {
  count: number
  bytes: number
  kept: string[]
}

const removeFolder = ({
  path,
  runQuietly,
}: {
  path: string
  runQuietly: RunQuietly
}) => runQuietly({
  command: 'rm',
  args: [
    '-rf',
    path,
  ],
})

async function finishCutOffRemovals({
  root,
  runQuietly,
  names,
  due,
}: {
  root: string
  runQuietly: RunQuietly
  names: string[]
  due(): boolean
}): Promise<boolean> {
  for (const name of names) {
    if (REMOVING.test(name)) {
      if (!due()) {
        return false
      }

      await removeFolder({
        path: join(
          root,
          name,
        ),
        runQuietly,
      })
    }
  }

  return true
}

export async function cleanFolder({
  titanId,
  task,
  due,
  runQuietly,
}: {
  titanId: string
  task: string
  due(): boolean
  runQuietly: RunQuietly
}): Promise<Cleaned | { skipped: string }> {
  const folder = runtimeFolder({ task })
  const kept: string[] = []
  let count = 0
  let bytes = 0
  const found = await candidates({
    folder,
    runQuietly,
  })

  if (!found.length) {
    return {
      count,
      bytes,
      kept,
    }
  }

  const inUse = folderInUse({
    titanId,
    task,
    folder,
    programs: await programsInUse(),
  })

  if (inUse) {
    return { skipped: inUse }
  }

  const finishedRemovals = await finishCutOffRemovals({
    root: folder.path,
    runQuietly,
    names: await readdir(folder.path),
    due,
  })

  if (!finishedRemovals) {
    return { skipped: 'the task is active again' }
  }

  const leftovers = await leftoversIn({
    folder,
    links: await linksTo({
      folders: [folder],
      runQuietly,
    }),
    runQuietly,
  })

  for (const leftover of leftovers) {
    if (!CLEANED_KINDS.includes(leftover.kind)) {
      continue
    }

    if (leftover.keep) {
      kept.push(`${relative(
        folder.path,
        leftover.path,
      )}: ${leftover.keep}`)
      continue
    }

    if (!due()) {
      return { skipped: 'the task is active again' }
    }

    // A stop can cut the deletion off, and a half-deleted folder would look installed to a reopened task.
    const removing = join(
      folder.path,
      `${basename(leftover.path)}.${randomUUID()}.removing`,
    )
    await rename(
      leftover.path,
      removing,
    )
    await removeFolder({
      path: removing,
      runQuietly,
    })
    count++
    bytes += leftover.bytes
  }

  return {
    count,
    bytes,
    kept,
  }
}
