import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

// The home by the name the person gave it, for what Othrys installs outside it: its login service, hooks and command.
export const configuredHome = (): string => process.env.OTHRYS_HOME || resolve(
  homedir(),
  '.othrys',
)

const realFolders = new Map<string, string>()

function realFolder({ path }: { path: string }): string {
  const known = realFolders.get(path)

  if (known) {
    return known
  }

  try {
    const real = realpathSync(path)
    realFolders.set(
      path,
      real,
    )

    return real
  } catch {
    const parent = dirname(path)

    return parent === path ? path : join(
      realFolder({ path: parent }),
      basename(path),
    )
  }
}

// One path for one home, whatever symlinks lead to it, so nothing keyed by a path inside it is kept twice.
export const othrysHome = (): string => realFolder({ path: resolve(configuredHome()) })

export const taskRuntimeDir = ({ task }: { task: string }) => resolve(
  othrysHome(),
  'runtime',
  'tasks',
  task,
)

export function within({
  root,
  path,
}: {
  root: string
  path: string
}): boolean {
  const part = relative(
    root,
    path,
  )

  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`)
}

export function expandHome({
  path,
  home = homedir(),
}: {
  path: string
  home?: string
}): string {
  if (path === '~') {
    return home
  }

  return path.startsWith('~/') ? resolve(
    home,
    path.slice(2),
  ) : path
}

export function canonical({ path }: { path: unknown }): string | undefined {
  if (typeof path !== 'string' || !path.startsWith('/')) {
    return undefined
  }

  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

export const homeScoped = ({ titanId }: { titanId: string }) => {
  const home = resolve(othrysHome())

  return `${canonical({ path: home }) ?? home}\u0000${titanId}`
}
