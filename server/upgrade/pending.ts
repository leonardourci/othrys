import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { processStart } from '#store/process-identity.ts'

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
  writeFileSync(
    join(
      pendingBuild({ root }),
      'ready.json',
    ),
    JSON.stringify({
      commit,
      directory: `dist.build.${randomUUID()}`,
    }),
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

export function activateAfterStopped({ root }: { root: string }) {
  const home = process.env.OTHRYS_HOME ?? join(
    homedir(),
    '.othrys',
  )

  try {
    const claim = JSON.parse(readFileSync(
      join(
        home,
        'server.lock',
      ),
      'utf8',
    )) as {
      pid: number
      processStart: string
    }

    const validPid = Number.isInteger(claim.pid) && claim.pid > 0
    const sameProcess = validPid && processStart({ pid: claim.pid }) === claim.processStart

    if (sameProcess) {
      return
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) {
      throw error
    }
  }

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
