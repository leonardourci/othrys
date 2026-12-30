import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stopChild } from '#agents/stop-child.ts'
import { readSettingsFile } from '#settings/file.ts'
import { INSTALL_TIMEOUT_MS } from './limits.ts'
import { projectEntry } from './settings.ts'

type Installed = 'packages' | 'python environment'

interface LockFile {
  file: string
  // Another file that must lie beside it.
  beside?: string
  installs: Installed
  command: string
}

// KEEP: the lock file is part of the worker's change, so each command installs what it says and leaves it alone.
const LOCK_FILES: LockFile[] = [
  {
    file: 'pnpm-lock.yaml',
    installs: 'packages',
    command: 'pnpm install --frozen-lockfile',
  },
  {
    file: 'yarn.lock',
    beside: '.yarnrc.yml',
    installs: 'packages',
    command: 'yarn install --immutable',
  },
  {
    file: 'yarn.lock',
    installs: 'packages',
    command: 'yarn install --frozen-lockfile',
  },
  {
    file: 'bun.lock',
    installs: 'packages',
    command: 'bun install --frozen-lockfile',
  },
  {
    file: 'bun.lockb',
    installs: 'packages',
    command: 'bun install --frozen-lockfile',
  },
  {
    file: 'package-lock.json',
    installs: 'packages',
    command: 'npm ci',
  },
  {
    file: 'npm-shrinkwrap.json',
    installs: 'packages',
    command: 'npm ci',
  },
  {
    file: 'uv.lock',
    installs: 'python environment',
    command: 'uv sync --frozen',
  },
  {
    file: 'poetry.lock',
    installs: 'python environment',
    command: 'poetry install',
  },
]
const INSTALLED: Installed[] = [
  'packages',
  'python environment',
]

const lockFileIn = ({
  folder,
  installs,
}: {
  folder: string
  installs: Installed
}): LockFile | undefined => {
  const has = ({ file }: { file: string }) => existsSync(join(
    folder,
    file,
  ))

  return LOCK_FILES.find(lock => lock.installs === installs && has(lock)
    && (!lock.beside || has({ file: lock.beside })))
}

export interface Install {
  command: string
  from: 'settings' | 'lock file'
}

// The command that installs what the lock files of a folder ask for.
export function lockFileInstall({ folder }: { folder: string }): string | undefined {
  const commands = INSTALLED.flatMap(installs => lockFileIn({
    folder,
    installs,
  })?.command ?? [])

  return commands.join(' && ') || undefined
}

// The command that installs a project's packages in a folder of it: the project's own setting, or what its lock files ask for.
export function installOf({
  project,
  folder,
}: {
  project: string
  folder: string
}): Install | undefined {
  const own = projectEntry({
    document: readSettingsFile().document,
    path: project,
  })?.[1].install

  if (own) {
    return {
      command: own,
      from: 'settings',
    }
  }

  const command = lockFileInstall({ folder })

  return command ? {
    command,
    from: 'lock file',
  } : undefined
}

// Whether the install brings these packages back. A command read from the lock files knows only what the folder's own ones cover.
export function installBrings({
  install,
  root,
  path,
  installs,
}: {
  install?: Install
  root: string
  path: string
  installs: Installed
}): boolean {
  if (install?.from !== 'lock file') {
    return install !== undefined
  }

  let folder = dirname(path)

  while (folder !== root && !lockFileIn({
    folder,
    installs,
  })) {
    folder = dirname(folder)
  }

  return folder === root && lockFileIn({
    folder: root,
    installs,
  }) !== undefined
}

export function runInstall({
  command,
  folder,
  env,
  logFile,
  signal,
}: {
  command: string
  folder: string
  env: NodeJS.ProcessEnv
  logFile: string
  signal?: AbortSignal
}): Promise<'installed' | 'failed'> {
  const output = openSync(
    logFile,
    'w',
    0o600,
  )

  const {
    promise,
    resolve,
  } = Promise.withResolvers<'installed' | 'failed'>()
  const child = spawn(
    '/bin/sh',
    [
      '-c',
      command,
    ],
    {
      cwd: folder,
      env: {
        ...env,
        CI: 'true',
      },
      stdio: [
        'ignore',
        output,
        output,
      ],
      // KEEP: a stopped install takes the programs it started with it, so none still writes when the agent starts.
      detached: true,
    },
  )
  closeSync(output)
  // KEEP: an install must not hold back a server that stops; the next start in the copy installs again.
  child.unref()
  const stop = () => stopChild({ child })
  const timer = setTimeout(
    stop,
    INSTALL_TIMEOUT_MS,
  ).unref()
  signal?.addEventListener(
    'abort',
    stop,
    { once: true },
  )
  child.once(
    'error',
    () => resolve('failed'),
  )
  child.once(
    'exit',
    code => resolve(code === 0 ? 'installed' : 'failed'),
  )

  return promise.finally(() => {
    clearTimeout(timer)
    signal?.removeEventListener(
      'abort',
      stop,
    )
  })
}
