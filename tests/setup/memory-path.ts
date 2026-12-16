import { join } from 'node:path'

export function memoryFilePath({ file }: { file: string }): string {
  const [
    , kind,
    id,
  ] = /^(projects|titans)\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\.md$/.exec(file) ?? []

  return kind ? join(
    process.env.OTHRYS_HOME!,
    kind,
    id!,
    'memory.md',
  ) : join(
    process.env.OTHRYS_HOME!,
    'memory',
    file,
  )
}
