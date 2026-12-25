import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { log } from '#core/diagnostics.ts'
import { programsInUse } from '#core/process-paths.ts'
import { othrysHome, taskRuntimeDir } from '#store/paths.ts'
import { replaceFile } from '#store/storage.ts'
import { candidates, folderInUse, leftoversIn, linksTo, REMOVING, taskFolders, type Leftover, type TaskFolder } from './leftovers.ts'
import type { Card } from './model.ts'
import type { RunQuietly } from './run-quietly.ts'
import { missingOnRemote } from './unsaved-work.ts'

const STARTED_FILE = 'cleanup-started'
const ACTIVE_AGAIN = 'the task is active again'

interface Cleaned {
  count: number
  bytes: number
  kept: string[]
  // Why some of it waits for another try.
  later?: string
}

// The one folder on its way out, saved before it moves, so a start after a crash knows what to put back or delete.
interface Move {
  from: string
  checking: string
  removing: string
}

let moving = false

const movePath = () => join(
  othrysHome(),
  'runtime',
  'cleanup-move.json',
)

const exists = ({ path }: { path: string }) => lstatSync(
  path,
  { throwIfNoEntry: false },
) !== undefined

const forgetMove = () => rmSync(
  movePath(),
  { force: true },
)

function savedMove(): Move | undefined {
  if (!existsSync(movePath())) {
    return undefined
  }

  try {
    const move = JSON.parse(readFileSync(
      movePath(),
      'utf8',
    )) as Move

    return REMOVING.test(move.removing) ? move : undefined
  } catch (error) {
    log({
      level: 'error',
      operation: 'task.cleanup-restore',
      file: movePath(),
      error,
    })

    return undefined
  }
}

function putBack({ move }: { move: Move }): void {
  if (exists({ path: move.from })) {
    log({
      level: 'error',
      operation: 'task.cleanup-restore',
      file: move.checking,
      error: new Error('its old place is taken, so it stays beside it'),
    })
  } else {
    renameSync(
      move.checking,
      move.from,
    )
  }

  forgetMove()
}

export function putBackCutOffMove(): void {
  const move = moving ? undefined : savedMove()

  if (move && exists({ path: move.checking })) {
    putBack({ move })
  }
}

const deleteAside = ({
  move,
  runQuietly,
}: {
  move: Move
  runQuietly: RunQuietly
}) => runQuietly({
  command: 'rm',
  args: [
    '-rf',
    move.removing,
  ],
})

async function changedSince({
  path,
  started,
  runQuietly,
}: {
  path: string
  started: string
  runQuietly: RunQuietly
}): Promise<boolean> {
  // The move itself touches only the folder's own entry. Packages share files with the pnpm store, whose links change on their own.
  const changes = lstatSync(path).isDirectory() ? [
    '-mindepth',
    '1',
    '(',
    '-newer',
    started,
    '-o',
    '-cnewer',
    started,
    '(',
    '-type',
    'd',
    '-o',
    '-links',
    '1',
    ')',
    ')',
  ] : [
    '-newer',
    started,
  ]
  const changed = await runQuietly({
    command: 'find',
    args: [
      path,
      ...changes,
      '-print',
      '-quit',
    ],
  })

  return changed !== ''
}

// Moves the leftover aside, checks it where nothing can reach it by its old name, and deletes it or puts it back.
async function removeLeftover({
  leftover,
  started,
  due,
  inUse,
  runQuietly,
}: {
  leftover: Leftover
  started: string
  due(): boolean
  inUse(): Promise<string | undefined>
  runQuietly: RunQuietly
}): Promise<string | undefined> {
  const id = randomUUID()
  const move: Move = {
    from: leftover.path,
    checking: `${leftover.path}.${id}.checking`,
    removing: `${leftover.path}.${id}.removing`,
  }
  replaceFile({
    path: movePath(),
    text: JSON.stringify(move),
  })
  renameSync(
    move.from,
    move.checking,
  )

  let reason: string | undefined

  try {
    const changed = await changedSince({
      path: move.checking,
      started,
      runQuietly,
    })
    reason = changed ? 'it changed while it was checked' : await inUse()
  } catch (error) {
    putBack({ move })

    throw error
  }

  if (!due()) {
    reason = ACTIVE_AGAIN
  }

  if (reason) {
    putBack({ move })

    return reason
  }

  renameSync(
    move.checking,
    move.removing,
  )
  await deleteAside({
    move,
    runQuietly,
  })
  forgetMove()

  return undefined
}

async function clonesStay({ leftover }: { leftover: Leftover }): Promise<string | undefined> {
  for (const path of leftover.clones) {
    const reason = await missingOnRemote({ path })

    if (reason) {
      return reason
    }
  }

  return undefined
}

function removeEmptyFolder({ path }: { path: string }): void {
  try {
    rmdirSync(path)
  } catch (error) {
    if (![
      'ENOTEMPTY',
      'EEXIST',
    ].includes((error as NodeJS.ErrnoException).code ?? '')) {
      throw error
    }
  }
}

async function holdsSomething({
  folder,
  runQuietly,
}: {
  folder: TaskFolder
  runQuietly: RunQuietly
}): Promise<boolean> {
  if (folder.temp) {
    return true
  }

  return (await candidates({
    folder,
    runQuietly,
  })).length > 0
}

async function clean({
  titanId,
  card,
  started,
  due,
  runQuietly,
}: {
  titanId: string
  card: Card
  started: string
  due(): boolean
  runQuietly: RunQuietly
}): Promise<Cleaned> {
  const result: Cleaned = {
    count: 0,
    bytes: 0,
    kept: [],
  }
  const cutOff = savedMove()

  if (cutOff && exists({ path: cutOff.removing })) {
    await deleteAside({
      move: cutOff,
      runQuietly,
    })
    forgetMove()
  }

  if (card.copy?.state === 'active') {
    result.later = 'its copy is not settled yet'
  }

  const folders: TaskFolder[] = []

  for (const folder of taskFolders({ card })) {
    if (await holdsSomething({
      folder,
      runQuietly,
    })) {
      folders.push(folder)
    }
  }

  if (!folders.length) {
    return result
  }

  // Its time tells what changed after this point.
  writeFileSync(
    started,
    '',
  )
  const links = await linksTo({
    folders,
    runQuietly,
  })

  for (const folder of folders) {
    const inUse = async () => folderInUse({
      titanId,
      task: card.id,
      folder,
      programs: await programsInUse(),
    })

    const wholeInUse = await inUse()

    if (wholeInUse) {
      result.later = wholeInUse
      continue
    }

    const leftovers = await leftoversIn({
      folder,
      links,
      runQuietly,
    })

    for (const leftover of leftovers) {
      const name = join(
        basename(folder.path),
        relative(
          folder.path,
          leftover.path,
        ),
      )

      const keep = leftover.keep ?? await clonesStay({ leftover })

      if (keep) {
        result.kept.push(`${name}: ${keep}`)
        continue
      }

      const stayed = due() ? await removeLeftover({
        leftover,
        started,
        due,
        inUse,
        runQuietly,
      }) : ACTIVE_AGAIN

      if (stayed === ACTIVE_AGAIN) {
        result.later = stayed

        return result
      }

      if (stayed) {
        result.later = `${name}: ${stayed}`
        continue
      }

      result.count++
      result.bytes += leftover.bytes
    }

    if (folder.temp && !readdirSync(folder.path).length) {
      removeEmptyFolder({ path: folder.path })
    }
  }

  return result
}

export async function cleanTask({
  titanId,
  card,
  due,
  runQuietly,
}: {
  titanId: string
  card: Card
  due(): boolean
  runQuietly: RunQuietly
}): Promise<Cleaned> {
  const started = join(
    taskRuntimeDir({ task: card.id }),
    STARTED_FILE,
  )
  moving = true

  try {
    return await clean({
      titanId,
      card,
      started,
      due,
      runQuietly,
    })
  } finally {
    moving = false
    rmSync(
      started,
      { force: true },
    )
  }
}
