import { join } from 'node:path'

export function memoryFilePath({
  file,
  home = process.env.OTHRYS_HOME,
}: {
  file: string
  home?: string
}): string {
  if (!home) {
    throw new Error('A scratch OTHRYS_HOME is required')
  }

  const [
    , kind,
    id,
  ] = /^(projects|titans)\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\.md$/.exec(file) ?? []

  return kind && id ? join(
    home,
    kind,
    id,
    'memory.md',
  ) : join(
    home,
    'memory',
    file,
  )
}
