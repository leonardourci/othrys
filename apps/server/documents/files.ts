import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { basename, extname, join, relative, sep } from 'node:path'
import { parseDocument } from 'yaml'
import { othrysHome } from '#store/paths.ts'
import { documentsDir, TEMPLATE_NAME } from './folder.ts'

export const DOCUMENTS = 'documents/'
export const EXTENSIONS = [
  '.md',
  '.html',
]
const HEAD_BYTES = 4096
const SETTLED_MS = 1000
export const HEADER = /^(?:<!--\s*)?---\n([\s\S]*?)\n---/
const TITLE = /^# (.+)$|<title>([^<]+)<\/title>/m

interface Head {
  hasHeader: boolean
  title?: string
  titan?: string
  project?: string
  date?: string
}

export interface DocumentFile {
  file: string
  key: string
  changed: number
  head: Head
}

interface Folder {
  changed: number
  folders: string[]
  documents: string[]
}

const knownFolders = new Map<string, Folder>()
const knownHeads = new Map<string, {
  key: string
  head: Head
}>()

function firstBytes({ path }: { path: string }): string {
  const file = openSync(
    path,
    'r',
  )

  try {
    const buffer = Buffer.alloc(HEAD_BYTES)

    return buffer.toString(
      'utf8',
      0,
      readSync(
        file,
        buffer,
      ),
    )
  } finally {
    closeSync(file)
  }
}

const words = ({ value }: { value: unknown }) => {
  const text = typeof value === 'string' ? value.trim() : ''

  return text || undefined
}

function headerFields({ header }: { header: string }): unknown {
  try {
    return parseDocument(
      header,
      {
        logLevel: 'silent',
        schema: 'failsafe',
      },
    ).toJS()
  } catch {
    return undefined
  }
}

function readHead({ path }: { path: string }): Head {
  const text = firstBytes({ path })
  const header = HEADER.exec(text)?.[1]
  const fields = header === undefined ? undefined : headerFields({ header })
  const {
    title,
    titan,
    project,
    date,
  } = (typeof fields === 'object' && fields !== null ? fields : {}) as Record<string, unknown>
  const [
    , heading,
    pageTitle,
  ] = TITLE.exec(text) ?? []

  const named = {
    title: words({ value: title }),
    titan: words({ value: titan }),
    project: words({ value: project }),
  }

  return {
    ...named,
    hasHeader: Object.values(named).some(Boolean),
    title: named.title ?? heading ?? pageTitle,
    date: /^\d{4}-\d{2}-\d{2}/.exec(words({ value: date }) ?? '')?.[0],
  }
}

function headOf({
  path,
  key,
}: {
  path: string
  key: string
}): Head {
  const known = knownHeads.get(path)

  if (known?.key === key) {
    return known.head
  }

  const head = readHead({ path })
  knownHeads.set(
    path,
    {
      key,
      head,
    },
  )

  return head
}

export function titleOf({ path }: { path: string }): string {
  const {
    size,
    mtimeMs,
  } = statSync(path)

  return headOf({
    path,
    key: `${size}:${mtimeMs}`,
  }).title ?? basename(path)
}

const isDocument = ({ name }: { name: string }) =>
  name !== TEMPLATE_NAME && EXTENSIONS.includes(extname(name))

function readFolder({ path }: { path: string }): Omit<Folder, 'changed'> {
  const entries = readdirSync(
    path,
    { withFileTypes: true },
  ).filter(({ name }) => !name.startsWith('.'))
  const pathOf = ({ name }: { name: string }) => join(
    path,
    name,
  )

  return {
    folders: entries.filter(entry => entry.isDirectory()).map(pathOf),
    documents: entries.filter(entry => entry.isFile() && isDocument(entry)).map(pathOf),
  }
}

function folderAt({ path }: { path: string }): Omit<Folder, 'changed'> {
  const stat = statSync(
    path,
    { throwIfNoEntry: false },
  )

  if (!stat) {
    return {
      folders: [],
      documents: [],
    }
  }

  const known = knownFolders.get(path)

  if (known?.changed === stat.mtimeMs) {
    return known
  }

  const folder = {
    changed: stat.mtimeMs,
    ...readFolder({ path }),
  }

  // KEEP: two changes in one tick of the disk's clock leave the same time.
  if (Date.now() - stat.mtimeMs > SETTLED_MS) {
    knownFolders.set(
      path,
      folder,
    )
  }

  return folder
}

function* pathsIn({ path }: { path: string }): Generator<void, string[]> {
  const {
    folders,
    documents,
  } = folderAt({ path })
  const paths = [...documents]
  yield

  for (const folder of folders) {
    paths.push(...yield* pathsIn({ path: folder }))
  }

  return paths
}

export function* documentFileSteps(): Generator<void, DocumentFile[]> {
  const root = documentsDir({ home: othrysHome() })
  const files: DocumentFile[] = []

  for (const path of yield* pathsIn({ path: root })) {
    const stat = statSync(
      path,
      { throwIfNoEntry: false },
    )

    if (stat) {
      const key = `${stat.size}:${stat.mtimeMs}`
      files.push({
        file: `${DOCUMENTS}${relative(
          root,
          path,
        ).split(sep)
          .join('/')}`,
        key,
        changed: stat.mtimeMs,
        head: headOf({
          path,
          key,
        }),
      })
      yield
    }
  }

  return files
}
