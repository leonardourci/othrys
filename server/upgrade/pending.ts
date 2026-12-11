import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const POINTER = 'active-build.json'
const BUILD_DIRECTORY = /^dist\.build\.[a-f0-9-]+$/

export const pendingBuild = ({ root }: { root: string }) => join(
  root,
  '.othrys-upgrade',
)

interface Activation {
  commit: string
  directory: string
}

function readActivation({ path }: { path: string }): Activation | undefined {
  if (!existsSync(path)) {
    return undefined
  }

  const activation = JSON.parse(readFileSync(
    path,
    'utf8',
  )) as Activation

  if (!/^[a-f0-9]{40,64}$/.test(activation.commit) || !BUILD_DIRECTORY.test(activation.directory)) {
    throw new Error('The build activation record is invalid.')
  }

  return activation
}

export const activeBuildDirectory = ({ root }: { root: string }) => {
  const activation = readActivation({
    path: join(
      root,
      'dist',
      POINTER,
    ),
  })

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
  pointToBuild({
    root,
    activation,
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
  const activation = readActivation({
    path: join(
      root,
      'dist',
      POINTER,
    ),
  })

  if (activation) {
    pointToBuild({
      root,
      activation,
    })
  }
}
