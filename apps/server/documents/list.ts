import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, join, relative, sep } from 'node:path'
import { parseDocument } from 'yaml'
import { titanIds } from '#core/home-migration.ts'
import { loadTitan } from '#core/store.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import { polisFor } from '#poleis/poleis.service.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { readSettingsFile, type SettingsDocument } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { within } from '#store/paths.ts'
import { othrysHome, replaceFile } from '#store/storage.ts'
import { documentsDir, TEMPLATE_NAME } from './folder.ts'

export const DOCUMENTS = 'documents/'
const PAGE = 40
const HEAD_BYTES = 4096
const EXTENSIONS = [
  '.md',
  '.html',
]
const HEADER = /^(?:<!--\s*)?---\n([\s\S]*?)\n---/
const TITLE = /^# (.+)$|<title>([^<]+)<\/title>/m

export interface DocumentEntry {
  // The path the memory command reads and saves it by.
  file: string
  title: string
  titan?: string
  project?: string
  date: string
}

interface Listed extends DocumentEntry {
  changed: number
  poleis: string[]
}

interface Head {
  title?: string
  titan?: string
  project?: string
  date?: string
}

const heads = new Map<string, {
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

function readHead({ path }: { path: string }): Head {
  const text = firstBytes({ path })
  const header = HEADER.exec(text)?.[1]
  const fields: unknown = header === undefined ? undefined : parseDocument(
    header,
    {
      logLevel: 'silent',
      schema: 'failsafe',
    },
  ).toJS()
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

  return {
    title: words({ value: title }) ?? heading ?? pageTitle,
    titan: words({ value: titan }),
    project: words({ value: project }),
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
  const known = heads.get(path)

  if (known?.key === key) {
    return known.head
  }

  const head = readHead({ path })
  heads.set(
    path,
    {
      key,
      head,
    },
  )

  return head
}

const polisOfTitan = ({
  document,
  titan,
}: {
  document: SettingsDocument
  titan: string
}) => {
  const [
    , settings,
  ] = Object.entries(document.titans).find(([
    id,
    { name },
  ]) => id === titan || name === titan) ?? []

  return settings && (settings.polis ?? DEFAULT_POLIS)
}

function poleisOfProject({
  document,
  project,
}: {
  document: SettingsDocument
  project: string
}): string[] {
  const folder = projectFolderName({ name: project })
  const [
    , settings,
  ] = Object.entries(document.projects)
    .find(([name]) => projectFolderName({ name }) === folder) ?? []
  const covering = settings?.repo ? polisFor({ folders: [settings.repo] }) : undefined

  if (covering?.folder) {
    return [covering.polis]
  }

  return (settings?.titans ?? []).flatMap(titan => polisOfTitan({
    document,
    titan,
  }) ?? [])
}

const linkedDocument = ({ url }: { url: string }) => {
  const start = url.indexOf(`/${DOCUMENTS}`)

  return start < 0 ? undefined : url.slice(start + 1)
}

// A document without a header belongs to the Titan whose task links it.
function linkingTitans(): Map<string, string> {
  const found = new Map<string, string>()

  for (const titanId of titanIds()) {
    for (const card of Object.values(loadTitan({ titanId }).state.cards)) {
      for (const file of card.links.flatMap(link => linkedDocument(link) ?? [])) {
        found.set(
          file,
          titanId,
        )
      }
    }
  }

  return found
}

function allDocuments(): Listed[] {
  const root = documentsDir({ home: othrysHome() })
  const { document } = readSettingsFile()
  const poleis = Object.keys(document.poleis ?? {})
  const linking = linkingTitans()

  return readdirSync(
    root,
    {
      recursive: true,
      withFileTypes: true,
    },
  ).filter(entry => entry.isFile() && entry.name !== TEMPLATE_NAME)
    .filter(entry => EXTENSIONS.includes(extname(entry.name)))
    .map(entry => {
      const path = join(
        entry.parentPath,
        entry.name,
      )
      const stat = statSync(path)
      const file = `${DOCUMENTS}${relative(
        root,
        path,
      ).split(sep)
        .join('/')}`
      const head = headOf({
        path,
        key: `${stat.size}:${stat.mtimeMs}`,
      })
      const titan = head.titan ?? (head.project ? undefined : linking.get(file))
      const ofTitan = titan && polisOfTitan({
        document,
        titan,
      })
      const belongs = ofTitan ? [ofTitan] : head.project ? poleisOfProject({
        document,
        project: head.project,
      }) : []

      return {
        file,
        title: head.title ?? basename(entry.name),
        titan,
        project: head.project,
        date: head.date ?? new Date(stat.mtimeMs).toISOString()
          .slice(
            0,
            10,
          ),
        changed: stat.mtimeMs,
        poleis: belongs.filter(polis => poleis.includes(polis)),
      }
    })
    .toSorted((
      a,
      b,
    ) => b.date.localeCompare(a.date) || b.changed - a.changed)
}

// The documents of a polis, newest first; without one, those that belong to none.
export function listDocuments({
  polis,
  after,
}: {
  polis: string
  after: number
}): {
  documents: DocumentEntry[]
  total: number
} {
  const own = allDocuments().filter(({ poleis }) => polis ? poleis.includes(polis) : !poleis.length)

  return {
    documents: own.slice(
      after,
      after + PAGE,
    ).map(({
      file,
      title,
      titan,
      project,
      date,
    }) => ({
      file,
      title,
      titan,
      project,
      date,
    })),
    total: own.length,
  }
}

// How many documents each polis has; the ones that belong to none count under an empty name.
export function countDocuments(): Record<string, number> {
  const counts: Record<string, number> = {}

  for (const { poleis } of allDocuments()) {
    for (const polis of poleis.length ? poleis : ['']) {
      counts[polis] = (counts[polis] ?? 0) + 1
    }
  }

  return counts
}

function documentPath({ file }: { file: string }): string {
  const parts = file.slice(DOCUMENTS.length).split('/')
  const isPlain = parts.every(part => part && !part.startsWith('.') && !/[\\\0]/.test(part))

  const root = documentsDir({ home: othrysHome() })
  const path = join(
    root,
    ...parts,
  )
  const isDocument = isPlain && EXTENSIONS.includes(extname(file)) && within({
    root: realpathSync(root),
    path: realpathSync(path),
  })

  if (!isDocument) {
    throw new TitanError({
      message: `${file} is not a document`,
      code: 'VALIDATION_ERROR',
    })
  }

  return path
}

export const readDocument = ({ file }: { file: string }) => readFileSync(
  documentPath({ file }),
  'utf8',
)

export const saveDocument = ({
  file,
  text,
}: {
  file: string
  text: string
}) => replaceFile({
  path: documentPath({ file }),
  text,
})
