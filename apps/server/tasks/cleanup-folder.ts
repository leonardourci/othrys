import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, symlinkSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { log } from '#diagnostics/diagnostics.ts'
import { programsInUse } from '#app/process-paths.ts'
import { settleCopy } from '#projects/copy-settle.ts'
import { git } from '#projects/git.ts'
import { TitanError } from '#store/errors.ts'
import { othrysHome, taskRuntimeDir, within } from '#store/paths.ts'
import { replaceFile } from '#store/storage.ts'
import { bytesOf, candidates, folderInUse, isClone, isCopy, leftoversIn, NOT_A_BUILD_REASON, NOT_IGNORED_REASON, PROGRAM_USES_IT, REMOVING, taskFolders, type Leftover, type LinksTo, type TaskFolder } from './leftovers.ts'
import type { Card } from './model.ts'
import { noteOnce } from './notes.ts'
import type { RunQuietly } from './run-quietly.ts'
import { discardRedundantSave, isFileFailure, keptFilesRoot, keptLeftover, saveLeftover, savedFolderFailure, type SaveAttempt } from './cleanup-save.ts'

const FIND_PATTERN_CHARACTERS = /[\\*?[\]]/g
const STARTED_FILE = 'cleanup-started'
const ACTIVE_AGAIN = 'the task is active again'
const IN_USE_CHECKS = 3
const IN_USE_PAUSE_MS = 1000

export interface Cleaned {
  count: number
  bytes: number
  kept: string[]
  refused?: boolean
  later?: string
}

// How the copy of a card that only waits is cleaned: its packages and builds go, and everything else stays.
export interface IdleCleanup {
  copy: TaskFolder
  reasonToStay({ leftover }: { leftover: Leftover }): string | undefined
  // Runs the removal of one folder, so its caller can record it before and hold others back meanwhile.
  remove({
    leftover,
    run,
  }: {
    leftover: Leftover
    run(): Promise<string | undefined>
  }): Promise<string | undefined>
}

interface Move {
  from: string
  checking: string
  removing: string
  kept?: string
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
  } else if (move && !exists({ path: move.removing })) {
    forgetMove()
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
  if (move.kept && !exists({ path: move.from })) {
    symlinkSync(
      move.kept,
      move.from,
    )
  }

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

const literalFindPattern = ({ path }: { path: string }): string => path.replace(
  FIND_PATTERN_CHARACTERS,
  '\\$&',
)

async function changedSince({
  path,
  started,
  runQuietly,
  changedByCleanup,
}: {
  path: string
  changedByCleanup: string[]
  started: string
  runQuietly: RunQuietly
}): Promise<boolean> {
  // KEEP: the move touches only the folder's own entry, and packages share files with the pnpm store, whose links change on their own.
  const isFolder = lstatSync(path).isDirectory()
  const skipFolderItself = isFolder ? [
    '-mindepth',
    '1',
  ] : []
  const changes = isFolder ? [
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
      ...skipFolderItself,
      '-name',
      '.git',
      '-prune',
      '-o',
      ...changes,
      ...changedByCleanup.flatMap(name => [
        '!',
        '-path',
        literalFindPattern({
          path: join(
            path,
            name,
          ),
        }),
      ]),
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
  save,
  kept,
  attempt,
  changedByCleanup,
  deletedBeside,
}: {
  leftover: Leftover
  // The folder it is deleted beside; its own place when left out.
  deletedBeside?: string
  kept?: string
  attempt: SaveAttempt
  changedByCleanup: string[]
  save?({ path }: { path: string }): Promise<void>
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
    removing: `${deletedBeside ?? name}.${id}.removing`,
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
      changedByCleanup,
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

  if (save) {
    const discardSaveIfPossible = async () => {
      try {
        if (kept && due() && !await inUse()) {
          await discardRedundantSave({
            to: kept,
            checking: move.checking,
            original: move.from,
            attempt,
          })
        }
      } catch (error) {
        if (!isFileFailure({ error })) {
          throw error
        }
      }
    }

    let afterSave: string | undefined

    try {
      await save({ path: move.checking })
      move.kept = kept && existsSync(kept) ? kept : undefined
      replaceFile({
        path: movePath(),
        text: JSON.stringify(move),
      })

      const changed = await changedSince({
        path: move.checking,
        started,
        runQuietly,
        changedByCleanup,
      })
      afterSave = changed ? 'it changed while its work was saved' : await inUse()
    } catch (error) {
      putBack({ move })
      await discardSaveIfPossible()
      throw savedFolderFailure({
        error,
        checking: move.checking,
        original: move.from,
      })
    }

    if (!due()) {
      afterSave = ACTIVE_AGAIN
    }

    if (afterSave) {
      putBack({ move })
      await discardSaveIfPossible()

      return afterSave
    }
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
  idle,
}: {
  titanId: string
  card: Card
  started: string
  due(): boolean
  linksTo: LinksTo
  runQuietly: RunQuietly
  idle?: IdleCleanup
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

  if (!idle && card.copy?.state === 'active') {
    result.later = 'its copy is not settled yet'
  }

  const folders: TaskFolder[] = []

  for (const folder of idle ? [idle.copy] : taskFolders({ card })) {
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

    const links = await linksTo({ folders })
    const leftovers = await leftoversIn({
      folder,
      links,
      runQuietly,
      keptRoot: keptFilesRoot({ task: card.id }),
    })

    let cloneThatStays: string | undefined
    const changedByCleanup = new Set<string>()
    const keptRoots: string[] = []

    for (const leftover of leftovers) {
      if (idle && leftover.kind === 'copy') {
        continue
      }

      const name = join(
        basename(folder.path),
        relative(
          folder.path,
          leftover.path,
        ),
      )

      const heldChild = keptRoots.find(path => within({
        root: leftover.path,
        path,
      }))
      const keep = leftover.keep ?? idle?.reasonToStay({ leftover }) ?? (heldChild ? 'it holds a folder that could not be saved' : undefined)

      if (keep) {
        if (folder.temp && leftover.path === folder.path) {
          await noteOnce({
            titanId,
            task: card.id,
            source: 'task.cleanup',
            text: `Kept ${leftover.path}: ${keep}.`,
            meta: {
              actor: 'othrys',
              at: new Date().toISOString(),
            },
          })
        }

        result.kept.push(`${name}: ${keep}`)

        if (keep !== NOT_IGNORED_REASON && keep !== NOT_A_BUILD_REASON) {
          keptRoots.push(leftover.path)
        }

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
      const kept = leftover.save ? keptLeftover({
        task: card.id,
        folder,
        path: leftover.path,
      }) : undefined
      const attempt: SaveAttempt = {
        copied: [],
        written: [],
        links: [],
      }
      const changedBelow = [...changedByCleanup].filter(path => within({
        root: leftover.path,
        path,
      })).map(path => relative(
        leftover.path,
        path,
      ))
      let stayed: string | undefined

      try {
        const remove = async () => due() ? await removeLeftover({
          leftover,
          attempt,
          started,
          due,
          inUse,
          runQuietly,
          changedByCleanup: changedBelow,
          // KEEP: Git ignores a folder only by its own name, so half of it must not lie in a copy an agent works in.
          deletedBeside: idle?.copy.path,
          kept,
          save: kept ? ({ path }) => saveLeftover({
            task: card.id,
            folder,
            leftover,
            attempt,
            path,
            links,
            to: kept,
          }) : undefined,
        }) : ACTIVE_AGAIN
        stayed = idle ? await idle.remove({
          leftover,
          run: remove,
        }) : await remove()
      } catch (error) {
        if (!(error instanceof TitanError) || error.code !== 'COPY_FAILED') {
          throw error
        }

        result.kept.push(`${name}: ${error.message}`)
        result.refused = true
        keptRoots.push(leftover.path)

        if (leftover.kind === 'clone') {
          cloneThatStays = name
        }

        continue
      }

      if (stayed === ACTIVE_AGAIN) {
        result.later = stayed

        return result
      }

      if (stayed) {
        result.later = `${name}: ${stayed}`
        keptRoots.push(leftover.path)
        continue
      }

      changedByCleanup.add(leftover.path)

      for (let parent = dirname(leftover.path); within({
        root: folder.path,
        path: parent,
      }); parent = dirname(parent)) {
        changedByCleanup.add(parent)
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

      const savedBytes = kept && existsSync(kept) ? (await bytesOf({
        paths: [kept],
        runQuietly,
      })).get(kept) ?? 0 : 0
      result.count++
      result.bytes += Math.max(
        0,
        leftover.bytes - savedBytes,
      )
    }

    if (folder.temp && existsSync(folder.path) && !readdirSync(folder.path).length) {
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
  idle,
}: {
  titanId: string
  card: Card
  due(): boolean
  linksTo: LinksTo
  runQuietly: RunQuietly
  idle?: IdleCleanup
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
      idle,
    })
  } finally {
    moving = false
    rmSync(
      started,
      { force: true },
    )
  }
}
