import { lstatSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { log } from '#core/diagnostics.ts'
import { TitanError } from '#store/errors.ts'
import { privateDir } from '#store/storage.ts'

// Sockets in this folder must fit the system's path limit of about 100 characters.
const SHORT_ID_LENGTH = 8

// macOS's own TMPDIR is already long, so macOS and Linux use /tmp. Windows has no /tmp, and its temp folder belongs to the user.
function tempRoot(): string {
  const systemRoot = process.platform === 'win32' ? tmpdir() : '/tmp'

  return realpathSync(process.env.OTHRYS_TEMP_ROOT ?? systemRoot)
}

// Anyone can create folders in /tmp, so one that belongs to another user, or is a link, is never used.
function ownPrivateFolder({ path }: { path: string }): string {
  const entry = lstatSync(
    path,
    { throwIfNoEntry: false },
  )
  const uid = process.getuid?.()
  const othersFolder = uid !== undefined && entry?.uid !== uid

  if (entry && (!entry.isDirectory() || othersFolder)) {
    throw new TitanError({
      message: `the temp folder ${path} is not a folder of this user`,
      code: 'CONFLICT',
    })
  }

  privateDir({ dir: path })

  return path
}

export function tempFolderName({ task }: { task: string }): string {
  const id = task.replace(
    /^task-/,
    '',
  )
  const fileName = id.replace(
    /[^\w-]/g,
    '-',
  )

  return fileName.slice(
    0,
    SHORT_ID_LENGTH,
  )
}

function tempPaths({ task }: { task: string }) {
  const uid = process.getuid?.()
  const shared = join(
    tempRoot(),
    uid === undefined ? 'othrys' : `othrys-${uid}`,
  )

  return {
    shared,
    folder: join(
      shared,
      tempFolderName({ task }),
    ),
  }
}

export const tempFolderPath = ({ task }: { task: string }): string => tempPaths({ task }).folder

export function taskTempFolder({ task }: { task: string }): string | undefined {
  try {
    const {
      shared,
      folder,
    } = tempPaths({ task })
    ownPrivateFolder({ path: shared })

    return ownPrivateFolder({ path: folder })
  } catch (error) {
    log({
      level: 'warn',
      operation: 'task.temp-folder',
      taskId: task,
      error,
    })

    return undefined
  }
}

export function taskTempEnvironment({ task }: { task: string }): Record<string, string> {
  const folder = taskTempFolder({ task })

  if (!folder) {
    return {}
  }

  return {
    TMPDIR: folder,
    // Windows reads these two.
    TEMP: folder,
    TMP: folder,
    // Claude Code keeps its own files outside TMPDIR.
    CLAUDE_CODE_TMPDIR: folder,
  }
}
