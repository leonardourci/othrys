import { join } from 'node:path'
import { polisFor } from '#poleis/poleis.service.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { readSettingsFile, type SettingsDocument } from '#settings/file.ts'
import { othrysHome } from '#store/paths.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { archiveFile, readMemory, saveMemory } from './files.ts'
import { ARCHIVE_FILE } from './names.ts'

const SECTION_START = /^(?=## )/m
const SOURCE = /^## (poleis|titans|projects)\/([^\s/]+?)(?:\/memory)?(?:\.md)?(?=\s|$)/
const HEADING = '# Archive\n'

function projectPolis({
  document,
  folder,
}: {
  document: SettingsDocument
  folder: string
}): string | undefined {
  const [
    , project,
  ] = Object.entries(document.projects)
    .find(([name]) => projectFolderName({ name }) === folder) ?? []

  const attached = project?.poleis ?? []

  if (attached.length > 1) {
    return undefined
  }

  if (attached.length === 1) {
    return attached[0]
  }

  if (!project?.repo) {
    return undefined
  }

  const {
    polis,
    folder: covered,
  } = polisFor({ folders: [project.repo] })

  return covered ? polis : undefined
}

function sectionPolis({
  section,
  document,
}: {
  section: string
  document: SettingsDocument
}): string | undefined {
  const [
    , kind,
    name,
  ] = SOURCE.exec(section) ?? []

  if (!kind || !name) {
    const heading = section.split('\n')[0]!.toLowerCase()
    const words = heading.split(/[^\p{L}\p{N}]+/u)
    const namedTitans = Object.values(document.titans)
      .filter(titan => titan.name && words.includes(titan.name.toLowerCase()))
    const poleis = new Set(namedTitans.map(titan => titan.polis))

    return poleis.size === 1 ? [...poleis][0] : undefined
  }

  if (kind === 'poleis') {
    return name
  }

  return kind === 'titans' ? document.titans[name]?.polis : projectPolis({
    document,
    folder: name,
  })
}

export function splitArchive(): string | undefined {
  const { document } = readSettingsFile()
  const { poleis = {} } = document
  const text = readMemory({ file: ARCHIVE_FILE })

  if (Object.keys(poleis).length < 2 || !text) {
    return undefined
  }

  const kept: string[] = []
  const moved = new Map<string, string[]>()

  for (const section of text.split(SECTION_START)) {
    const polis = sectionPolis({
      section,
      document,
    })

    if (polis === undefined || !poleis[polis]) {
      kept.push(section)
      continue
    }

    moved.set(
      polis,
      [
        ...moved.get(polis) ?? [],
        section,
      ],
    )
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

  for (const [
    polis,
    sections,
  ] of moved) {
    const file = archiveFile({ polis })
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
  const files = [...moved.keys()].map(polis => `memory/${archiveFile({ polis })}`)

  return `Moved archived memories to ${files.join(' and ')}; the archive as it was is in ${copy}`
}
