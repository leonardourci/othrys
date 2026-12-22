import { randomUUID } from 'node:crypto'
import { runFile } from '#core/run-process.ts'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '#core/diagnostics.ts'
import { TitanError } from '#store/errors.ts'
import { sqlite } from '#store/sqlite.ts'

const POINTER = 'active-build.json'
const BUILD_DIRECTORY = /^dist\.build\.[a-f0-9-]+$/
const ACTIVATION_BUSY_MS = 5000

function withBuildActivationLock<T>({
  root,
  fn,
}: {
  root: string
  fn(): T
}): T {
  const db = new (sqlite().DatabaseSync)(join(
    root,
    'dist/build-activation.sqlite',
  ))

  try {
    db.exec(`PRAGMA busy_timeout=${ACTIVATION_BUSY_MS}`)

    try {
      db.exec('BEGIN IMMEDIATE')
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5) {
        throw error
      }

      throw new TitanError({
        code: 'SERVER_STARTING',
        message: 'Another Othrys process is holding the checkout activation lock. Try again after it finishes.',
        cause: error,
      })
    }

    const value = fn()
    db.exec('COMMIT')

    return value
  } finally {
    db.close()
  }
}

export const pendingBuild = ({ root }: { root: string }) => join(
  root,
  '.othrys-upgrade',
)

const previousPendingBuild = ({ root }: { root: string }) => join(
  root,
  '.othrys-build-previous',
)

const hasPendingBuild = ({ root }: { root: string }) => existsSync(pendingBuild({ root }))
  || existsSync(previousPendingBuild({ root }))

function restorePendingBuild({ root }: { root: string }) {
  const pending = pendingBuild({ root })
  const previous = previousPendingBuild({ root })

  if (!existsSync(pending) && existsSync(previous)) {
    renameSync(
      previous,
      pending,
    )
  }
}

interface Activation {
  commit: string
  directory: string
  previous?: string
}

function readActivation({ path }: { path: string }): Activation | undefined {
  let text: string

  try {
    text = readFileSync(
      path,
      'utf8',
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  }

  const activation = JSON.parse(text) as Activation

  if (!/^[a-f0-9]{40,64}$/.test(activation.commit) || !BUILD_DIRECTORY.test(activation.directory)
    || (activation.previous !== undefined && !BUILD_DIRECTORY.test(activation.previous))) {
    throw new Error('The build activation record is invalid.')
  }

  return activation
}

const activeBuild = ({ root }: { root: string }) => readActivation({
  path: join(
    root,
    'dist',
    POINTER,
  ),
})

export const activeBuildDirectory = ({ root }: { root: string }) => {
  const activation = activeBuild({ root })

  return activation ? join(
    root,
    activation.directory,
  ) : undefined
}

export function startupBuildDirectory({ root }: { root: string }) {
  const pending = pendingBuild({ root })
  const staging = existsSync(pending) ? pending : previousPendingBuild({ root })
  const activation = readActivation({
    path: join(
      staging,
      'ready.json',
    ),
  })

  if (!activation) {
    return activeBuildDirectory({ root })
  }

  const staged = join(
    staging,
    'dist',
  )

  return existsSync(staged) ? staged : join(
    root,
    activation.directory,
  )
}

export function selectActiveBuild({ root }: { root: string }) {
  if (!hasPendingBuild({ root }) && !activeBuild({ root })) {
    return undefined
  }

  return withBuildActivationLock({
    root,
    fn: () => activeBuildDirectory({ root }),
  })
}

// The restart code of the build the next start activates, made importable where it is staged: its imports
// resolve inside the staged build and its packages come from the staged source, until activation removes both.
export function stagedRestart({ root }: { root: string }) {
  const pending = pendingBuild({ root })
  const staging = existsSync(pending) ? pending : previousPendingBuild({ root })
  const restart = join(
    staging,
    'dist/upgrade/restart.js',
  )

  if (!existsSync(join(
    staging,
    'ready.json',
  )) || !existsSync(restart)) {
    return undefined
  }

  return withBuildActivationLock({
    root,
    fn: () => {
      writeFileSync(
        join(
          staging,
          'package.json',
        ),
        JSON.stringify({
          type: 'module',
          imports: { '#*.ts': './dist/*.js' },
        }),
      )
      const modules = join(
        staging,
        'node_modules',
      )

      if (existsSync(join(
        staging,
        'source/node_modules',
      )) && !lstatSync(
        modules,
        { throwIfNoEntry: false },
      )) {
        symlinkSync(
          'source/node_modules',
          modules,
          'dir',
        )
      }

      return restart
    },
  })
}

export function prepareActivation({
  root,
  commit,
  staging = pendingBuild({ root }),
}: {
  root: string
  commit: string
  staging?: string
}) {
  const ready = join(
    staging,
    'ready.json',
  )
  const stagedRecord = `${ready}.next`
  writeFileSync(
    stagedRecord,
    JSON.stringify({
      commit,
      directory: `dist.build.${randomUUID()}`,
    }),
  )
  renameSync(
    stagedRecord,
    ready,
  )

  const pending = pendingBuild({ root })

  if (staging === pending) {
    return
  }

  withBuildActivationLock({
    root,
    fn: () => {
      const previous = previousPendingBuild({ root })
      restorePendingBuild({ root })
      rmSync(
        previous,
        {
          recursive: true,
          force: true,
        },
      )

      if (existsSync(pending)) {
        renameSync(
          pending,
          previous,
        )
      }

      try {
        renameSync(
          staging,
          pending,
        )
      } catch (error) {
        restorePendingBuild({ root })
        throw error
      }

      rmSync(
        previous,
        {
          recursive: true,
          force: true,
        },
      )
    },
  })
}

function pointToBuild({
  root,
  activation,
}: {
  root: string
  activation: Activation
}) {
  const pointer = join(
    root,
    'dist',
    POINTER,
  )
  const stagedPointer = `${pointer}.next`
  writeFileSync(
    stagedPointer,
    JSON.stringify(activation),
  )
  renameSync(
    stagedPointer,
    pointer,
  )
}

export function activatePendingBuild({ root }: { root: string }): boolean {
  if (!hasPendingBuild({ root })) {
    return false
  }

  return withBuildActivationLock({
    root,
    fn: () => activateBuild({ root }),
  })
}

export function finishCheckoutBuild({ root }: { root: string }) {
  if (!hasPendingBuild({ root }) && !activeBuild({ root })) {
    return
  }

  withBuildActivationLock({
    root,
    fn: () => {
      for (const directory of [
        previousPendingBuild({ root }),
        pendingBuild({ root }),
      ]) {
        rmSync(
          directory,
          {
            recursive: true,
            force: true,
          },
        )
      }

      rmSync(
        join(
          root,
          'dist',
          POINTER,
        ),
        { force: true },
      )
    },
  })
}

function activateBuild({ root }: { root: string }): boolean {
  restorePendingBuild({ root })
  const pending = pendingBuild({ root })
  const activation = readActivation({
    path: join(
      pending,
      'ready.json',
    ),
  })

  if (!activation) {
    return false
  }

  rmSync(
    previousPendingBuild({ root }),
    {
      recursive: true,
      force: true,
    },
  )

  const staged = join(
    pending,
    'dist',
  )
  const destination = join(
    root,
    activation.directory,
  )

  if (existsSync(staged)) {
    renameSync(
      staged,
      destination,
    )
  }

  const source = join(
    pending,
    'source',
  )
  const installedSource = join(
    destination,
    'source',
  )

  if (existsSync(source)) {
    renameSync(
      source,
      installedSource,
    )
  }

  const modules = join(
    destination,
    'node_modules',
  )

  if (existsSync(join(
    installedSource,
    'node_modules',
  )) && !lstatSync(
    modules,
    { throwIfNoEntry: false },
  )) {
    symlinkSync(
      'source/node_modules',
      modules,
      'dir',
    )
  }

  const version = JSON.parse(readFileSync(
    join(
      destination,
      'version.json',
    ),
    'utf8',
  )) as { commit?: string }

  if (version.commit && !activation.commit.startsWith(version.commit)) {
    throw new Error('The pending build does not match its activation record.')
  }

  writeFileSync(
    join(
      destination,
      'package.json',
    ),
    JSON.stringify({
      type: 'module',
      imports: { '#*.ts': './*.js' },
    }),
  )
  const current = activeBuild({ root })
  pointToBuild({
    root,
    activation: {
      ...activation,
      previous: current?.directory === activation.directory ? current.previous : current?.directory,
    },
  })
  rmSync(
    pending,
    {
      recursive: true,
      force: true,
    },
  )

  return true
}

export function recoverPendingBuild({
  root,
  preflight,
}: {
  root: string
  preflight?({ directory }: { directory: string | undefined }): void
}) {
  if (!hasPendingBuild({ root }) && !activeBuild({ root })) {
    return undefined
  }

  return withBuildActivationLock({
    root,
    fn: () => {
      preflight?.({ directory: startupBuildDirectory({ root }) })
      activateBuild({ root })

      return activeBuildDirectory({ root })
    },
  })
}

const PROCESS_SCAN_OPTIONS = {
  encoding: 'utf8' as const,
  timeout: 5000,
  maxBuffer: 16 * 1024 * 1024,
}

async function processPaths(): Promise<string[]> {
  const { stdout: commands } = await runFile({
    command: '/bin/ps',
    args: [
      '-axww',
      '-o',
      'pid=',
      '-o',
      'command=',
    ],
    options: PROCESS_SCAN_OPTIONS,
  })
  const pids = commands.trimEnd().split('\n')
    .flatMap(line => /^\s*(\d+)\s/.exec(line)?.[1] ?? [])

  if (!pids.includes(String(process.pid))) {
    throw new Error('The process listing did not include Othrys.')
  }

  if (process.platform === 'darwin') {
    const { stdout: directories } = await runFile({
      command: '/usr/sbin/lsof',
      args: [
        '-nP',
        '-a',
        '-d',
        'cwd',
        '-Fpn',
      ],
      options: PROCESS_SCAN_OPTIONS,
    })
    const workingDirectories = directories.split('\n')

    if (!workingDirectories.includes(`p${process.pid}`)) {
      throw new Error('The working directory listing did not include Othrys.')
    }

    return [
      commands,
      ...workingDirectories.filter(line => line.startsWith('n')).map(line => line.slice(1)),
    ]
  }

  if (process.platform !== 'linux') {
    throw new Error('Process working directory inspection is unavailable on this platform.')
  }

  const directories = [readlinkSync('/proc/self/cwd')]

  for (const pid of pids) {
    try {
      directories.push(readlinkSync(`/proc/${pid}/cwd`))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code

      if (code !== 'ENOENT' && code !== 'ESRCH') {
        throw error
      }
    }
  }

  return [
    commands,
    ...directories,
  ]
}

export async function reclaimInactiveBuilds({ root }: { root: string }) {
  try {
    // New runtimes must not enter a directory list based on an older activation record.
    const entries = readdirSync(
      root,
      { withFileTypes: true },
    )
    const active = activeBuild({ root })

    if (!active) {
      return
    }

    const readyPath = join(
      pendingBuild({ root }),
      'ready.json',
    )
    const next = readActivation({ path: readyPath })
    const observed = activeBuild({ root })

    if (observed?.directory !== active.directory || observed?.previous !== active.previous) {
      return
    }

    const inactive = entries.filter(entry => entry.isDirectory() && BUILD_DIRECTORY.test(entry.name)
      && entry.name !== active.directory
      && entry.name !== active.previous
      && entry.name !== next?.directory)

    if (!inactive.length) {
      return
    }

    const paths = await processPaths()
    const afterScan = activeBuild({ root })
    const pendingAfterScan = readActivation({ path: readyPath })

    if (afterScan?.directory !== active.directory || afterScan?.previous !== active.previous
      || pendingAfterScan?.directory !== next?.directory) {
      return
    }

    for (const { name } of inactive) {
      if (paths.some(path => path.includes(name))) {
        continue
      }

      rmSync(
        join(
          root,
          name,
        ),
        {
          recursive: true,
          force: true,
        },
      )
    }
  } catch (error) {
    log({
      level: 'warn',
      operation: 'upgrade.reclaim',
      status: `Deferred runtime cleanup: ${(error as Error).message}`,
    })
  }
}
