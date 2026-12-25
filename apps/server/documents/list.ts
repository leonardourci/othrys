import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, extname, join, relative, sep } from 'node:path'
import { titanIds } from '#store/home-migration.ts'
import { loadTitan } from '#store/store.ts'
import { drawingFile } from '#drawings/files.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import { poleisOfProject } from '#poleis/poleis.service.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { readSettingsFile, type SettingsDocument } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { finishLoadingAsync, LOADING_YIELD_MS } from '#store/loading.ts'
import { within } from '#store/paths.ts'
import { othrysHome, replaceFile } from '#store/storage.ts'
import { indexedTaskFolder, indexedTaskOwner } from '#store/task-index.ts'
import type { Card } from '#tasks/model.ts'
import { documentFileSteps, DOCUMENTS, EXTENSIONS, titleOf, type DocumentFile } from './files.ts'
import { documentsDir } from './folder.ts'
import { searchSteps, type Found } from './search.ts'

const PAGE = 40
const FOLDERS_BELOW = 1
const NAMED = /documents\/[\w./-]+?\.(?:md|html)/g

export interface DocumentEntry extends Partial<Found> {
  file: string
  title: string
  titan?: string
  project?: string
  task?: string
  date: string
  drawing?: {
    titan: string
    task: string
    name: string
  }
}

interface Filed extends DocumentEntry {
  key: string
  changed: number
}

interface Listed extends Filed {
  titanName?: string
  poleis: string[]
}

const settingsOfTitan = ({
  document,
  titan,
}: {
  document: SettingsDocument
  titan: string
}) => Object.entries(document.titans).find(([
  id,
  { name },
]) => id === titan || name === titan)?.[1]

function poleisOfNamedProject({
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

  return settings ? poleisOfProject({
    document,
    project: settings,
  }) : []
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

const isNearTop = ({ file }: { file: string }) => dirname(file).split('/').length <= 1 + FOLDERS_BELOW

const isListed = ({
  file,
  head,
}: DocumentFile) => head.hasHeader || isNearTop({ file })

const namesNobody = ({ head }: DocumentFile) => !head.titan && !head.project

const dayOf = ({ time }: { time: number }) => new Date(time).toISOString()
  .slice(
    0,
    10,
  )

function* drawingSteps(): Generator<void, Filed[]> {
  const home = othrysHome()
  const found: Filed[] = []

  for (const titan of titanIds()) {
    for (const card of Object.values(loadTitan({ titanId: titan }).state.cards)) {
      for (const {
        name,
        title,
        versions,
      } of card.drawings ?? []) {
        const {
          digest,
          at,
        } = versions.at(-1)!
        const path = drawingFile({
          home,
          place: {
            titan,
            task: card.id,
            name,
            digest,
          },
        })

        if (!existsSync(path)) {
          continue
        }

        const changed = Date.parse(at)
        found.push({
          file: relative(
            home,
            path,
          ).split(sep)
            .join('/'),
          key: digest,
          title,
          titan,
          project: card.project ?? undefined,
          task: card.title,
          date: dayOf({ time: changed }),
          changed,
          drawing: {
            titan,
            task: card.id,
            name,
          },
        })
      }

      yield
    }
  }

  return found
}

function* listedSteps(): Generator<void, Listed[]> {
  const files = (yield* documentFileSteps()).filter(isListed)
  const needsNaming = files.some(namesNobody)
  const naming = needsNaming ? yield* titansNamingDocuments() : undefined
  const documents = files.map((entry): Filed => {
    const {
      file,
      key,
      changed,
      head,
    } = entry

    return {
      file,
      key,
      title: head.title ?? basename(file),
      titan: namesNobody(entry) ? naming?.get(file) : head.titan,
      project: head.project,
      date: head.date ?? dayOf({ time: changed }),
      changed,
    }
  })
  const all = [
    ...documents,
    ...yield* drawingSteps(),
  ]
  const { document } = readSettingsFile()
  const poleis = Object.keys(document.poleis ?? {})
  const projects = [...new Set(all.flatMap(({ project }) => project ?? []))]
  const ofProjects = new Map(projects.map(project => [
    project,
    poleisOfNamedProject({
      document,
      project,
    }),
  ]))

  return all.map(entry => {
    const {
      titan,
      project,
    } = entry
    const named = titan ? settingsOfTitan({
      document,
      titan,
    }) : undefined
    const ofTitan = named && (named.polis ?? DEFAULT_POLIS)
    const ofProject = project ? ofProjects.get(project) ?? [] : []
    const belongs = ofTitan ? [ofTitan] : ofProject

    return {
      ...entry,
      titanName: named?.name ?? titan,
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
  query = '',
}: {
  polis: string
  after: number
  query?: string
}): Promise<{
  documents: DocumentEntry[]
  total: number
}> {
  const all = await allDocuments()
  const own = all.filter(({ poleis }) => polis ? poleis.includes(polis) : !poleis.length)
  const found = await finishLoadingAsync({
    steps: searchSteps({
      documents: own,
      query,
    }),
    yieldAfterMs: LOADING_YIELD_MS,
  })

  return {
    documents: found.slice(
      after,
      after + PAGE,
    ).map(({
      file,
      title,
      titan,
      project,
      task,
      date,
      drawing,
      titleRanges,
      excerpt,
    }) => ({
      file,
      title,
      titan,
      project,
      task,
      date,
      drawing,
      titleRanges,
      excerpt,
    })),
    total: found.length,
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

const TASK_DOCUMENT = /^tasks\/([^/]+)\/(documents\/.+)$/

export const isDocumentFile = ({ file }: { file: string }) =>
  file.startsWith(DOCUMENTS) || TASK_DOCUMENT.test(file)

export interface OpenedDocument {
  file: string
  titanId: string
}

function ownTaskFolder({
  task,
  titanId,
}: {
  task: string
  titanId: string
}): string | undefined {
  const placed = {
    home: othrysHome(),
    task,
  }

  return indexedTaskOwner(placed) === titanId ? indexedTaskFolder(placed) : undefined
}

function findDocument({
  file,
  titanId,
}: OpenedDocument): string | undefined {
  const [
    , task,
    inTask,
  ] = TASK_DOCUMENT.exec(file) ?? []
  const parts = (inTask ?? file).slice(DOCUMENTS.length).split('/')
  const isPlain = parts.every(part => part && !part.startsWith('.') && !/[\\\0]/.test(part))
  const home = task ? ownTaskFolder({
    task,
    titanId,
  }) : othrysHome()
  const root = home && documentsDir({ home })
  const path = root && join(
    root,
    ...parts,
  )
  const isDocument = path && isPlain && EXTENSIONS.includes(extname(file)) && isInside({
    root,
    path,
  })
  const isOwnFolder = !task || (home && root && isInside({
    root: home,
    path: root,
  }))

  return isDocument && isOwnFolder ? path : undefined
}

export function documentPath({ ...opened }: OpenedDocument): string {
  const path = findDocument(opened)

  if (!path) {
    throw new TitanError({
      message: `${opened.file} is not a document`,
      code: 'VALIDATION_ERROR',
    })
  }

  return path
}

export function documentTitle({ ...opened }: OpenedDocument): string | undefined {
  const path = findDocument(opened)

  return path && titleOf({ path })
}

export const readDocument = ({ ...opened }: OpenedDocument) => readFileSync(
  documentPath(opened),
  'utf8',
)

export const saveDocument = ({
  text,
  ...opened
}: OpenedDocument & { text: string }) => replaceFile({
  path: documentPath(opened),
  text,
})
