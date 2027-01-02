import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const defaultHome = () => resolve(
  homedir(),
  '.othrys',
)

export const configuredHome = (): string => process.env.OTHRYS_HOME || defaultHome()

function realFolder({ path }: { path: string }): string {
  try {
    return realpathSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }

    const parent = dirname(path)

    return parent === path ? path : join(
      realFolder({ path: parent }),
      basename(path),
    )
  }
}

const realHomes = new Map<string, string>()

export function othrysHome(): string {
  const path = resolve(configuredHome())
  const known = realHomes.get(path)

  if (known) {
    return known
  }

  const home = realFolder({ path })

  if (existsSync(path)) {
    realHomes.set(
      path,
      home,
    )
  }

  return home
}

export function homeNames(): string[] {
  const home = othrysHome()
  const owner = homedir()

  return home.startsWith(`${owner}/`) ? [
    home,
    `~${home.slice(owner.length)}`,
  ] : [home]
}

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

export function shortHome({ path }: { path: string }): string {
  const home = homedir()

  return path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path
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

export const isDefaultHome = (): boolean => othrysHome() === canonical({ path: defaultHome() })

export const homeScoped = ({ titanId }: { titanId: string }) => {
  const home = resolve(othrysHome())

  return `${canonical({ path: home }) ?? home}\u0000${titanId}`
}
