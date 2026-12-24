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

  if (!project?.repo || (project.poleis?.length ?? 0) > 1) {
    return undefined
  }

  const {
    polis,
    folder: covered,
  } = polisFor({ folders: [project.repo] })

  return covered ? polis : undefined
}

// The polis an archived section came from, when its heading names one; the rest is for a Titan to sort.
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
    const named = Object.values(document.titans)
      .filter(titan => titan.name && heading.split(/[^\p{L}\p{N}]+/u).includes(titan.name.toLowerCase()))
      .map(titan => titan.polis)

    return new Set(named).size === 1 ? named[0] : undefined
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

  const parts = text.split(SECTION_START)
  const placed = parts.map(section => {
    const polis = sectionPolis({
      section,
      document,
    })

    return {
      section,
      polis: polis !== undefined && poleis[polis] ? polis : undefined,
    }
  })
  const moved = Map.groupBy(
    placed.filter(({ polis }) => polis !== undefined),
    ({ polis }) => polis!,
  )

  if (!moved.size) {
    return undefined
  }

  const copy = join(
    'backups',
    `memory-archive-${new Date().toISOString()
      .replaceAll(
        ':',
        '-',
      )}.md`,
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
    // A start that was cut off after this file and before the shared one finds its sections here already.
    const missing = sections.map(({ section }) => section.trimEnd())
      .filter(section => !held.includes(section))
    saveMemory({
      file,
      text: `${[
        held.trimEnd(),
        ...missing,
      ].join('\n\n')}\n`,
    })
  }

  saveMemory({
    file: ARCHIVE_FILE,
    text: placed.filter(({ polis }) => polis === undefined).map(({ section }) => section)
      .join(''),
  })
  const files = [...moved.keys()].map(polis => `memory/${archiveFile({ polis })}`)

  return `Moved archived memories to ${files.join(' and ')}; the archive as it was is in ${copy}`
}
