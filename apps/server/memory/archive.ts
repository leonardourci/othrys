import { join } from 'node:path'
import { projectFolderName } from '#projects/folder-name.ts'
import { readSettingsFile, type SettingsDocument } from '#settings/file.ts'
import { polisBefore } from '#settings/poleis-move.ts'
import { othrysHome } from '#store/paths.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { recordBackup } from '#store/backups.ts'
import { titanLimit } from '#titan/limit.ts'
import { readMemory, saveMemory, titanArchiveFile } from './files.ts'
import { homePath } from './limits.ts'
import { ARCHIVE_FILE, OWNER_FILE, WORKERS_FILE } from './names.ts'

const SECTION_START = /^(?=## )/m
const SOURCE = /^## (poleis|titans|projects)\/([^\s/]+?)(?:\/memory)?(?:\.md)?(?=\s|$)/
const HEADING = '# Archive\n'

function sectionTitans({
  section,
  document,
}: {
  section: string
  document: SettingsDocument
}): string[] {
  const [
    , kind,
    name,
  ] = SOURCE.exec(section) ?? []
  const ids = Object.keys(document.titans)

  if (!kind || !name) {
    const heading = section.split('\n')[0]!.toLowerCase()
    const words = heading.split(/[^\p{L}\p{N}]+/u)
    const named = ids.filter(id => words.includes(document.titans[id]!.name?.toLowerCase() ?? ''))

    return named.length === 1 ? named : []
  }

  if (kind === 'poleis') {
    return ids.filter(titanId => polisBefore({
      document,
      titanId,
    }) === name)
  }

  if (kind === 'titans') {
    return ids.filter(id => id === name)
  }

  const repo = Object.entries(document.projects)
    .find(([project]) => projectFolderName({ name: project }) === name)?.[1].repo
  const others = repo && ids.some(id => titanLimit({
    titanId: id,
    folder: repo,
  }).foreign)

  return others ? ids.filter(id => !titanLimit({
    titanId: id,
    folder: repo,
  }).foreign) : []
}

export function splitArchive(): string | undefined {
  const { document } = readSettingsFile()
  const text = readMemory({ file: ARCHIVE_FILE })

  if (Object.keys(document.titans).length < 2 || !text) {
    return undefined
  }

  const kept: string[] = []
  const moved = new Map<string, string[]>()

  for (const section of text.split(SECTION_START)) {
    const titans = sectionTitans({
      section,
      document,
    })

    if (!titans.length) {
      kept.push(section)
      continue
    }

    for (const titanId of titans) {
      moved.set(
        titanId,
        [
          ...moved.get(titanId) ?? [],
          section,
        ],
      )
    }
  }

  if (!moved.size) {
    return undefined
  }

  const stamp = new Date().toISOString()
    .replaceAll(
      ':',
      '-',
    )
  const copy = join(
    'backups',
    `memory-archive-${stamp}.md`,
  )
  privateDir({
    dir: join(
      othrysHome(),
      'backups',
    ),
  })
  replaceFile({
    path: join(
      othrysHome(),
      copy,
    ),
    text,
  })
  recordBackup({
    home: othrysHome(),
    path: join(
      othrysHome(),
      copy,
    ),
    kind: 'memory-archive',
  })

  for (const [
    titanId,
    sections,
  ] of moved) {
    const file = titanArchiveFile({ titanId })
    const held = readMemory({ file }) || HEADING
    const notYetCopied = sections.map(section => section.trimEnd())
      .filter(section => !held.includes(section))
    saveMemory({
      file,
      text: `${[
        held.trimEnd(),
        ...notYetCopied,
      ].join('\n\n')}\n`,
    })
  }

  saveMemory({
    file: ARCHIVE_FILE,
    text: kept.join(''),
  })
  const files = [...moved.keys()].map(titanId => `memory/${titanArchiveFile({ titanId })}`)

  return `Moved archived memories to ${files.join(' and ')}; the archive as it was is in ${copy}`
}

export interface ArchivedNote {
  file: string
  text: string
  why: string
}

export function archiveNotes({
  titanId,
  notes,
  today,
}: {
  titanId: string
  notes: ArchivedNote[]
  today: string
}): void {
  for (const [
    file,
    kept,
  ] of Map.groupBy(
      notes,
      ({ file }) => file,
    )) {
    const shared = file === OWNER_FILE || file === WORKERS_FILE
    const archive = shared ? ARCHIVE_FILE : titanArchiveFile({ titanId })
    const heading = `## ${shared ? file : homePath({ file })}`
    const sections = (readMemory({ file: archive }) || HEADING).split(SECTION_START)
      .map(section => section.trimEnd())
    const lines = kept.map(({
      text,
      why,
    }) => `${text} (archived ${today}: ${why})`).join('\n')
    const held = sections.findIndex(section => section.split('\n')[0]!.trimEnd() === heading)

    if (held === -1) {
      sections.push(`${heading}\n\n${lines}`)
    } else {
      sections[held] += `\n${lines}`
    }

    saveMemory({
      file: archive,
      text: `${sections.join('\n\n')}\n`,
    })
  }
}
