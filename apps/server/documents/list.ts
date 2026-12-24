import { readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { titanIds } from '#core/home-migration.ts'
import { loadTitan } from '#core/store.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import { polisFor } from '#poleis/poleis.service.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { readSettingsFile, type SettingsDocument } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { finishLoadingAsync, LOADING_YIELD_MS } from '#store/loading.ts'
import { within } from '#store/paths.ts'
import { othrysHome, replaceFile } from '#store/storage.ts'
import type { Card } from '#tasks/model.ts'
import { documentFileSteps, DOCUMENTS, EXTENSIONS, type DocumentFile } from './files.ts'
import { documentsDir } from './folder.ts'

const PAGE = 40
const FOLDERS_BELOW = 1
const NAMED = /documents\/[\w./-]+?\.(?:md|html)/g

export interface DocumentEntry {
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

// KEEP: a card that did not change stays the same object, so each is searched once.
const namedInCards = new WeakMap<Card, string[]>()

function documentsNamedIn({ card }: { card: Card }): string[] {
  const known = namedInCards.get(card)

  if (known) {
    return known
  }

  const files = [...new Set(JSON.stringify(card).match(NAMED))]
  namedInCards.set(
    card,
    files,
  )

  return files
}

function* titansNamingDocuments(): Generator<void, Map<string, string>> {
  const found = new Map<string, string>()

  for (const titanId of titanIds()) {
    for (const card of Object.values(loadTitan({ titanId }).state.cards)) {
      for (const file of documentsNamedIn({ card })) {
        found.set(
          file,
          titanId,
        )
      }

      yield
    }
  }

  return found
}

// KEEP: deeper files without a header are parts of drawings; other documents link to them.
const isListed = ({
  file,
  head,
}: DocumentFile) => head.hasHeader || dirname(file).split('/').length <= 1 + FOLDERS_BELOW

const namesNobody = ({ head }: DocumentFile) => !head.titan && !head.project

function* listedSteps(): Generator<void, Listed[]> {
  const all = yield* documentFileSteps()
  const files = all.filter(isListed)
  const needsNaming = files.some(namesNobody)
  const naming = needsNaming ? yield* titansNamingDocuments() : undefined
  const { document } = readSettingsFile()
  const poleis = Object.keys(document.poleis ?? {})
  const projects = [...new Set(files.flatMap(({ head }) => head.project ?? []))]
  const ofProjects = new Map(projects.map(project => [
    project,
    poleisOfProject({
      document,
      project,
    }),
  ]))

  return files.map(entry => {
    const {
      file,
      changed,
      head,
    } = entry
    const titan = namesNobody(entry) ? naming?.get(file) : head.titan
    const ofTitan = titan && polisOfTitan({
      document,
      titan,
    })
    const ofProject = head.project ? ofProjects.get(head.project) ?? [] : []
    const belongs = ofTitan ? [ofTitan] : ofProject

    return {
      file,
      title: head.title ?? basename(file),
      titan,
      project: head.project,
      date: head.date ?? new Date(changed).toISOString()
        .slice(
          0,
          10,
        ),
      changed,
      poleis: belongs.filter(polis => poleis.includes(polis)),
    }
  })
    .toSorted((
      a,
      b,
    ) => b.date.localeCompare(a.date) || b.changed - a.changed)
}

const allDocuments = () => finishLoadingAsync({
  steps: listedSteps(),
  yieldAfterMs: LOADING_YIELD_MS,
})

export async function listDocuments({
  polis,
  after,
}: {
  polis: string
  after: number
}): Promise<{
  documents: DocumentEntry[]
  total: number
}> {
  const all = await allDocuments()
  const own = all.filter(({ poleis }) => polis ? poleis.includes(polis) : !poleis.length)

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

export async function countDocuments(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}

  for (const { poleis } of await allDocuments()) {
    for (const polis of poleis.length ? poleis : ['']) {
      counts[polis] = (counts[polis] ?? 0) + 1
    }
  }

  return counts
}

function isInside({
  root,
  path,
}: {
  root: string
  path: string
}): boolean {
  try {
    return within({
      root: realpathSync(root),
      path: realpathSync(path),
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }

    throw error
  }
}

function documentPath({ file }: { file: string }): string {
  const parts = file.slice(DOCUMENTS.length).split('/')
  const isPlain = parts.every(part => part && !part.startsWith('.') && !/[\\\0]/.test(part))

  const root = documentsDir({ home: othrysHome() })
  const path = join(
    root,
    ...parts,
  )
  const isDocument = isPlain && EXTENSIONS.includes(extname(file)) && isInside({
    root,
    path,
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
