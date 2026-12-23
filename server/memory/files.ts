import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { othrysHome, privateDir, replaceFile } from '#store/storage.ts'
import { TitanError } from '#store/errors.ts'
import { TITAN_ID } from '#titan/identity.ts'
import { COMPONENT, projectFolderName } from '#store/task-index.ts'
import type { TitanProject } from '#projects/model.ts'
import { ownerPolis } from './owner-polis.ts'
import { OWNER_FILE } from './names.ts'

export const memoryDir = () => join(
  othrysHome(),
  'memory',
)

export const polisFile = ({ polis }: { polis: string }) => `poleis/${polis}.md`
export const projectFile = ({ project }: { project: Pick<TitanProject, 'name'> }) => `projects/${projectFolderName({ name: project.name })}.md`
export const titanFile = ({ titanId }: { titanId: string }) => `titans/${titanId}.md`

function invalidMemoryFile({ file }: { file: string }): never {
  throw new TitanError({
    message: `${file} is not a memory file`,
    code: 'VALIDATION_ERROR',
    help: ['Name a .md file inside the memory folder, such as owner.md or projects/<name>.md'],
  })
}

const validMemoryName = ({ file }: { file: string }) => file.endsWith('.md') && !/[\\\0]/.test(file)
  && file.split('/').every(part => part && !part.startsWith('.'))

function folderMemory({ file }: { file: string }): {
  root: string
  parts: string[]
} | undefined {
  const [
    , kind,
    id,
  ] = /^(projects|titans)\/([^/]+)\.md$/.exec(file) ?? []

  if (!kind || !id || !(kind === 'projects' ? COMPONENT : TITAN_ID).test(id)) {
    return undefined
  }

  return {
    root: othrysHome(),
    parts: [
      kind,
      id,
      'memory.md',
    ],
  }
}

export function memoryPath({ file }: { file: string }): string {
  if (!validMemoryName({ file })) {
    invalidMemoryFile({ file })
  }

  const folder = folderMemory({ file })
  const parts = folder?.parts ?? file.split('/')
  let path = folder?.root ?? memoryDir()

  for (const [
    index,
    part,
  ] of parts.entries()) {
    const directory = lstatSync(
      path,
      { throwIfNoEntry: false },
    )

    if (directory && !directory.isDirectory()) {
      invalidMemoryFile({ file })
    }

    path = join(
      path,
      part,
    )

    if (index === parts.length - 1) {
      const entry = lstatSync(
        path,
        { throwIfNoEntry: false },
      )

      if (entry && !entry.isFile()) {
        invalidMemoryFile({ file })
      }
    }
  }

  return path
}

function readMemoryPath({ path }: { path: string }): string {
  try {
    return readFileSync(
      path,
      'utf8',
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return ''
    }

    throw error
  }
}

export function readMemory({ file }: { file: string }): string {
  return readMemoryPath({ path: memoryPath({ file }) })
}

export function memoryText({ file }: { file: string }): string {
  const path = memoryPath({ file })
  const text = readMemoryPath({ path })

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
  changed: number
  revision: string
}

function describe({
  file,
  path,
}: {
  file: string
  path: string
}): MemoryFile[] {
  const stat = lstatSync(
    path,
    { throwIfNoEntry: false },
  )

  if (!stat?.isFile() || !validMemoryName({ file })) {
    return []
  }

  return [
    {
      file,
      bytes: stat.size,
      changed: stat.mtimeMs,
      revision: `${stat.dev}:${stat.ino}:${stat.ctimeMs}`,
    },
  ]
}

function folderFiles({ kind }: { kind: 'projects' | 'titans' }): MemoryFile[] {
  const parent = join(
    othrysHome(),
    kind,
  )

  if (!lstatSync(
    parent,
    { throwIfNoEntry: false },
  )?.isDirectory()) {
    return []
  }

  return readdirSync(
    parent,
    { withFileTypes: true },
  ).flatMap(entry => {
    const file = `${kind}/${entry.name}.md`

    if (!entry.isDirectory() || !folderMemory({ file })) {
      return []
    }

    return describe({
      file,
      path: join(
        parent,
        entry.name,
        'memory.md',
      ),
    })
  })
}

export function memoryFiles(): MemoryFile[] {
  const root = memoryDir()
  const shared = lstatSync(
    root,
    { throwIfNoEntry: false },
  )?.isDirectory() ? readdirSync(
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
          .join('/')

        return folderMemory({ file }) ? [] : describe({
          file,
          path,
        })
      }) : []

  return [
    ...shared,
    ...folderFiles({ kind: 'projects' }),
    ...folderFiles({ kind: 'titans' }),
  ].sort((
    a,
    b,
  ) => a.file.localeCompare(b.file))
}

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
    ...new Set(attached.map(project => projectFile({ project }))),
  ]
}

type TitanPoleis = Record<string, { polis?: string }>

// A Titan whose polis got a new name keeps reading what its old polis file said.
export function copyPolisMemory({
  before = {},
  after = {},
}: {
  before?: TitanPoleis
  after?: TitanPoleis
}): void {
  for (const [
    id,
    { polis },
  ] of Object.entries(before)) {
    const renamed = after[id]?.polis

    if (!polis || !renamed || renamed === polis) {
      continue
    }

    const text = readMemory({ file: polisFile({ polis }) })
    const file = polisFile({ polis: renamed })

    if (text && !readMemory({ file })) {
      saveMemory({
        file,
        text,
      })
    }
  }
}
