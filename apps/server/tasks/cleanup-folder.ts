import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { log } from '#diagnostics/diagnostics.ts'
import { programsInUse } from '#app/process-paths.ts'
import { copySettling } from '#projects/copy-lease.ts'
import { settleCopy } from '#projects/copy-settle.ts'
import { git } from '#projects/git.ts'
import { TitanError } from '#store/errors.ts'
import { othrysHome, taskRuntimeDir } from '#store/paths.ts'
import { replaceFile } from '#store/storage.ts'
import { candidates, folderInUse, isClone, isCopy, leftoversIn, PROGRAM_USES_IT, REMOVING, taskFolders, type Leftover, type LinksTo, type TaskFolder } from './leftovers.ts'
import type { Card } from './model.ts'
import type { RunQuietly } from './run-quietly.ts'
import { missingOnRemote } from './unsaved-work.ts'

const STARTED_FILE = 'cleanup-started'
const ACTIVE_AGAIN = 'the task is active again'
const IN_USE_CHECKS = 3
const IN_USE_PAUSE_MS = 1000
const SETTLING_CHECKS = 600
const SETTLING_PAUSE_MS = 100

interface Cleaned {
  count: number
  bytes: number
  kept: string[]
  refused?: boolean
  later?: string
}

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

async function deleteAside({
  move,
  due,
  runQuietly,
}: {
  move: Move
  due(): boolean
  runQuietly: RunQuietly
}): Promise<boolean> {
  const remove = () => runQuietly({
    command: 'rm',
    args: [
      '-rf',
      move.removing,
    ],
  })
  const makeWritable = () => runQuietly({
    command: 'chmod',
    args: [
      '-R',
      'u+w',
      move.removing,
    ],
  })

  try {
    try {
      await remove()
    } catch {
      await makeWritable()
      await remove()
    }
  } catch (error) {
    if (!due()) {
      throw error
    }

    log({
      level: 'error',
      operation: 'task.cleanup-delete',
      file: move.removing,
      error,
    })
  }

  forgetMove()

  return !exists({ path: move.removing })
}

async function changedSince({
  path,
  started,
  runQuietly,
}: {
  path: string
  started: string
  runQuietly: RunQuietly
}): Promise<boolean> {
  // KEEP: the move touches only the folder's own entry, and packages share files with the pnpm store, whose links change on their own.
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
  const name = leftover.path.replace(
    REMOVING,
    '',
  )
  const move: Move = {
    from: leftover.path,
    checking: `${name}.${id}.checking`,
    removing: `${name}.${id}.removing`,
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
  const deleted = await deleteAside({
    move,
    due,
    runQuietly,
  })

  return deleted ? undefined : 'it could not be deleted'
}

async function clonesStay({ leftover }: { leftover: Leftover }): Promise<string | undefined> {
  for (const path of leftover.checkouts.filter(path => isClone({ path }))) {
    const reason = await missingOnRemote({ path })

    if (reason) {
      return reason
    }
  }

  return undefined
}

async function worktreeRecords({ leftover }: { leftover: Leftover }): Promise<string[]> {
  const records: string[] = []

  for (const path of leftover.checkouts.filter(path => !isClone({ path }))) {
    const record = await git({
      cwd: path,
      args: [
        'rev-parse',
        '--absolute-git-dir',
      ],
    })

    if (record.ok && basename(dirname(record.out)) === 'worktrees') {
      records.push(record.out)
    }
  }

  return records
}

async function holdsSomething({
  folder,
  runQuietly,
}: {
  folder: TaskFolder
  runQuietly: RunQuietly
}): Promise<boolean> {
  if (folder.temp || isCopy({ folder })) {
    return true
  }

  return (await candidates({
    folder,
    runQuietly,
  })).length > 0
}

// KEEP: a server start checks every kept copy again, and that check holds the task while the first cleanup begins.
async function waitForSettling({
  titanId,
  task,
  due,
}: {
  titanId: string
  task: string
  due(): boolean
}): Promise<void> {
  for (let check = 0; check < SETTLING_CHECKS && due(); check++) {
    if (!copySettling({
      titanId,
      task,
    })) {
      return
    }

    await pause(SETTLING_PAUSE_MS)
  }
}

async function saveAndRemoveCopy({
  titanId,
  card,
  folder,
  linksTo,
  due,
}: {
  titanId: string
  card: Card
  folder: TaskFolder
  linksTo: LinksTo
  due(): boolean
}): Promise<{
  kept?: string
  later?: string
}> {
  const checkAside = async ({ path }: { path: string }) => {
    const programs = await programsInUse()
    const used = folderInUse({
      titanId,
      task: card.id,
      folder,
      programs,
    })

    if (used || programs.uses({ path })) {
      return used ?? PROGRAM_USES_IT
    }

    return due() ? undefined : ACTIVE_AGAIN
  }

  await waitForSettling({
    titanId,
    task: card.id,
    due,
  })

  try {
    const { stays } = await settleCopy({
      titanId,
      ref: card.id,
      mode: 'save',
      meta: {
        actor: 'othrys',
        at: new Date().toISOString(),
      },
      checkAside,
      linksTo,
    })

    return { later: stays }
  } catch (error) {
    if (error instanceof TitanError && error.code === 'COPY_FAILED') {
      return { kept: error.message }
    }

    throw error
  }
}

// KEEP: a git command of the server itself can be in a copy for a moment, and giving up costs an hour.
async function staysInUse({
  inUse,
}: {
  inUse(): Promise<string | undefined>
}): Promise<string | undefined> {
  let reason = await inUse()

  for (let check = 1; reason && check < IN_USE_CHECKS; check++) {
    await pause(IN_USE_PAUSE_MS)
    reason = await inUse()
  }

  return reason
}

async function clean({
  titanId,
  card,
  started,
  due,
  linksTo,
  runQuietly,
}: {
  titanId: string
  card: Card
  started: string
  due(): boolean
  linksTo: LinksTo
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
      due,
      runQuietly,
    })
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

  writeFileSync(
    started,
    '',
  )
  const links = await linksTo({ folders })

  for (const folder of folders) {
    const inUse = async () => folderInUse({
      titanId,
      task: card.id,
      folder,
      programs: await programsInUse(),
    })

    const wholeInUse = await staysInUse({ inUse })

    if (wholeInUse) {
      result.later = wholeInUse
      continue
    }

    const leftovers = await leftoversIn({
      folder,
      links,
      runQuietly,
    })

    let cloneThatStays: string | undefined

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

        if (leftover.kind === 'clone') {
          cloneThatStays = name
        }

        continue
      }

      if (leftover.kind === 'copy' && cloneThatStays) {
        result.kept.push(`${name}: ${cloneThatStays} is another checkout`)
        continue
      }

      if (leftover.kind === 'copy') {
        if (result.later) {
          continue
        }

        const {
          kept,
          later,
        } = due() ? await saveAndRemoveCopy({
          titanId,
          card,
          folder,
          linksTo,
          due,
        }) : { later: ACTIVE_AGAIN }

        if (kept) {
          result.kept.push(`${name}: ${kept}`)
          result.refused = true
        } else if (later) {
          result.later = later === ACTIVE_AGAIN ? later : `${name}: ${later}`
        } else {
          const wentWithCopy = `${name}/`
          result.kept = result.kept.filter(item => !item.startsWith(wentWithCopy))
          result.count++
          result.bytes += leftover.bytes
        }

        continue
      }

      const records = await worktreeRecords({ leftover })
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

      for (const record of records) {
        rmSync(
          record,
          {
            recursive: true,
            force: true,
          },
        )
      }

      result.count++
      result.bytes += leftover.bytes
    }

    if (folder.temp && !readdirSync(folder.path).length) {
      rmdirSync(folder.path)
    }
  }

  return result
}

export async function cleanTask({
  titanId,
  card,
  due,
  linksTo,
  runQuietly,
}: {
  titanId: string
  card: Card
  due(): boolean
  linksTo: LinksTo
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
      linksTo,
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
