import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join, sep } from 'node:path'

const UNAVAILABLE = new Set([
  'ENOENT',
  'ENOTDIR',
  'EACCES',
  'EPERM',
  'ELOOP',
  'ENAMETOOLONG',
])

// Where a command runs from: its own path, or the first folder in PATH that holds it.
export function findProgram({
  command,
  skip,
}: {
  command: string
  skip?: string
}): string | undefined {
  const candidates = command.includes(sep) ? [command] : (process.env.PATH ?? '').split(delimiter)
    .filter(directory => directory !== skip)
    .map(directory => join(
      directory,
      command,
    ))

  return candidates.find(path => {
    try {
      if (!statSync(path).isFile()) {
        return false
      }

      accessSync(
        path,
        constants.X_OK,
      )

      return true
    } catch (error) {
      if (UNAVAILABLE.has((error as NodeJS.ErrnoException).code ?? '')) {
        return false
      }

      throw error
    }
  })
}
