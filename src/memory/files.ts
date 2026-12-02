import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { othrysHome, privateDir, replaceFile } from '#store/storage.ts'
import { TitanError } from '#store/errors.ts'
import type { TitanProject } from '#projects/model.ts'
import { ownerPolis } from './owner-polis.ts'
import { OWNER_FILE } from './names.ts'

// Memory is plain Markdown under <home>/memory, edited with ordinary file tools; the server only reads, shows and saves it.
export const memoryDir = () => join(
  othrysHome(),
  'memory',
)

const slug = ({ name }: { name: string }) => name.toLowerCase().replace(
  /[^a-z0-9]+/g,
  '-',
)
  .replace(
    /^-+|-+$/g,
    '',
  ) || 'project'

export const polisFile = ({ polis }: { polis: string }) => `poleis/${polis}.md`
export const projectFile = ({ project }: { project: Pick<TitanProject, 'name'> }) => `projects/${slug({ name: project.name })}.md`
export const titanFile = ({ titanId }: { titanId: string }) => `titans/${titanId}.md`

// A memory file named relative to the memory folder: a Markdown file inside it, never a path that leaves it.
export function memoryPath({ file }: { file: string }): string {
  const path = join(
    memoryDir(),
    file,
  )
  const inside = relative(
    memoryDir(),
    path,
  )

  if (!file.endsWith('.md') || !inside || inside.startsWith('..') || inside.split(sep).some(part => part.startsWith('.'))) {
    throw new TitanError({
      message: `${file} is not a memory file`,
      code: 'VALIDATION_ERROR',
      help: ['Name a .md file inside the memory folder, such as owner.md or projects/<name>.md'],
    })
  }

  return path
}

export function readMemory({ file }: { file: string }): string {
  const path = memoryPath({ file })

  return existsSync(path) ? readFileSync(
    path,
    'utf8',
  ) : ''
}

// A memory file as an agent reads it: its absolute path, then its full text.
export function memoryText({ file }: { file: string }): string {
  const path = memoryPath({ file })
  const text = readMemory({ file }).trimEnd()

  return text ? `Memory file ${path}:\n${text}` : `Memory file ${path} is empty; create it to save memory there.`
}

export function saveMemory({
  file,
  text,
}: {
  file: string
  text: string
}): void {
  const path = memoryPath({ file })
  privateDir({ dir: dirname(path) })
  replaceFile({
    path,
    text,
  })
}

export interface MemoryFile {
  file: string
  bytes: number
  // When the file last changed, in milliseconds; a page reads the file again when it moves.
  changed: number
}

// Every memory file, for the page: its name relative to the memory folder, its size and when it last changed.
export function memoryFiles(): MemoryFile[] {
  const root = memoryDir()

  if (!existsSync(root)) {
    return []
  }

  return readdirSync(
    root,
    {
      recursive: true,
      withFileTypes: true,
    },
  ).filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .flatMap(entry => {
      const path = join(
        entry.parentPath,
        entry.name,
      )
      const file = relative(
        root,
        path,
      ).split(sep)
      // An agent may delete a file between the listing and its stat.
      const stat = statSync(
        path,
        { throwIfNoEntry: false },
      )

      if (!stat || file.some(part => part.startsWith('.'))) {
        return []
      }

      return [
        {
          file: file.join('/'),
          bytes: stat.size,
          changed: stat.mtimeMs,
        },
      ]
    })
    .sort((
      a,
      b,
    ) => a.file.localeCompare(b.file))
}

// The memory files a Titan starts with: the owner's, its polis's when it has one, its own, then each attached project's.
export function titanMemoryFiles({
  titanId,
  state,
}: {
  titanId: string
  state: {
    config?: { polis?: string }
    projects?: Pick<TitanProject, 'name' | 'detached'>[]
  }
}): string[] {
  const polis = ownerPolis({ state })
  const attached = (state.projects ?? []).filter(project => !project.detached)

  return [
    OWNER_FILE,
    ...(polis === 'shared' ? [] : [polisFile({ polis })]),
    titanFile({ titanId }),
    ...attached.map(project => projectFile({ project })),
  ]
}
