import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '#core/diagnostics.ts'

const POINTER = 'active-build.json'
const BUILD_DIRECTORY = /^dist\.build\.[a-f0-9-]+$/

export const pendingBuild = ({ root }: { root: string }) => join(
  root,
  '.othrys-upgrade',
)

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

export function prepareActivation({
  root,
  commit,
}: {
  root: string
  commit: string
}) {
  const ready = join(
    pendingBuild({ root }),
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
  const ui = join(
    root,
    'dist/ui',
  )
  const target = `../${activation.directory}/ui`
  const current = lstatSync(
    ui,
    { throwIfNoEntry: false },
  )

  if (current?.isSymbolicLink() && readlinkSync(ui) === target) {
    return
  }

  const stagedLink = `${ui}.next`
  rmSync(
    stagedLink,
    { force: true },
  )
  symlinkSync(
    target,
    stagedLink,
    'dir',
  )

  if (current && !current.isSymbolicLink()) {
    rmSync(
      ui,
      { recursive: true },
    )
  }

  renameSync(
    stagedLink,
    ui,
  )
}

export function activatePendingBuild({ root }: { root: string }): boolean {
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

export function recoverPendingBuild({ root }: { root: string }) {
  activatePendingBuild({ root })
  const activation = activeBuild({ root })

  if (activation) {
    pointToBuild({
      root,
      activation,
    })
  }
}

const PROCESS_SCAN_OPTIONS = {
  encoding: 'utf8' as const,
  timeout: 5000,
  maxBuffer: 16 * 1024 * 1024,
}

function processPaths(): string[] {
  const commands = execFileSync(
    '/bin/ps',
    [
      '-axww',
      '-o',
      'pid=',
      '-o',
      'command=',
    ],
    PROCESS_SCAN_OPTIONS,
  )
  const pids = commands.trimEnd().split('\n')
    .flatMap(line => /^\s*(\d+)\s/.exec(line)?.[1] ?? [])

  if (!pids.includes(String(process.pid))) {
    throw new Error('The process listing did not include Othrys.')
  }

  if (process.platform === 'darwin') {
    const workingDirectories = execFileSync(
      '/usr/sbin/lsof',
      [
        '-nP',
        '-a',
        '-d',
        'cwd',
        '-Fpn',
      ],
      PROCESS_SCAN_OPTIONS,
    ).split('\n')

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

export function reclaimInactiveBuilds({ root }: { root: string }) {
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

    const next = readActivation({
      path: join(
        pendingBuild({ root }),
        'ready.json',
      ),
    })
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

    const paths = processPaths()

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
