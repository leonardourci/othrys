import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '#diagnostics/diagnostics.ts'
import { installOf, runInstall } from '#projects/install.ts'
import { taskRuntimeDir } from '#store/paths.ts'
import { copyAround, forgetRemovedPackages, preparingCopy, removedPackages, saveRemovedPackages } from '#tasks/idle-copy.ts'

const INSTALL_LOG = 'install.log'
const NAMED_FOLDERS = 5

interface AgentStart {
  titanId: string
  task: string
  // The folder the agent starts in.
  folder: string
  env: NodeJS.ProcessEnv
  signal?: AbortSignal
}

function missingText({ missing }: { missing: string[] }): string {
  const named = missing.slice(
    0,
    NAMED_FOLDERS,
  ).join(', ')
  const others = missing.length - NAMED_FOLDERS

  return others > 0 ? `${named} and ${others} more` : named
}

async function putBack({
  copy,
  titanId,
  task,
  env,
  signal,
}: Omit<AgentStart, 'folder'> & { copy: string }): Promise<void> {
  signal?.throwIfAborted()
  const removed = removedPackages({ copy })

  if (!removed?.folders.length) {
    return
  }

  const started = performance.now()
  const {
    project,
    folders,
  } = removed
  const install = installOf({
    project,
    folder: copy,
  })
  const logFile = join(
    taskRuntimeDir({ task }),
    INSTALL_LOG,
  )
  const status = install ? await runInstall({
    command: install.command,
    folder: copy,
    env,
    logFile,
    signal,
  }) : 'no install command'
  // KEEP: a start that was stopped leaves the record, so the next one installs.
  signal?.throwIfAborted()
  const missing = folders.filter(name => !existsSync(join(
    copy,
    name,
  )))
  const facts = [
    status === 'failed' && `\`${install!.command}\` failed to bring them back; its output is in ${logFile}.`,
    missing.length > 0 && `Not there now: ${missingText({ missing })}.`,
  ].filter(Boolean)
  const note = facts.length
    ? `This copy was idle, so Othrys removed its packages and builds to free disk space. ${facts.join(' ')}`
    : removed.note

  if (note) {
    saveRemovedPackages({
      copy,
      removed: {
        project,
        folders: [],
        note,
      },
    })
  } else {
    forgetRemovedPackages({ copy })
  }

  const line = {
    operation: 'task.packages-back',
    titanId,
    taskId: task,
    status,
    count: folders.length,
    ms: performance.now() - started,
  }
  log(status === 'failed' ? {
    ...line,
    level: 'warn',
  } : line)
}

// Installs again what an idle copy lost, before an agent starts in it. The agent starts even when that fails.
export async function bringPackagesBack({
  folder,
  ...start
}: AgentStart): Promise<void> {
  const copy = copyAround({ folder })

  if (!copy) {
    return
  }

  try {
    await preparingCopy({
      copy,
      run: () => putBack({
        ...start,
        copy,
      }),
    })
  } catch (error) {
    start.signal?.throwIfAborted()
    log({
      level: 'error',
      operation: 'task.packages-back',
      titanId: start.titanId,
      taskId: start.task,
      error,
    })
  }
}

// What an agent in this folder must still hear about packages Othrys removed.
export function packagesNote({ folder }: { folder?: string }): {
  text: string
  heard(): void
} | undefined {
  const copy = folder && copyAround({ folder })
  const text = copy ? removedPackages({ copy })?.note : undefined

  return copy && text ? {
    text: `Othrys: ${text}`,
    heard: () => forgetRemovedPackages({ copy }),
  } : undefined
}
