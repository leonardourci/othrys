import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { claimServer } from '#app/server-state.ts'
import { TitanError } from '#store/errors.ts'
import { othrysHome } from '#store/paths.ts'
import { memoryPath, projectFile, saveMemory, titanFile } from '#memory/files.ts'
import { OWNER_FILE } from '#memory/names.ts'
import { legacyProjectId } from './project-identity.ts'
import { recordBackup } from '#store/backups.ts'

const MIGRATION = 'memory-files'
const POLIS_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/
const polisFile = ({ polis }: { polis: string }) => `poleis/${polis}.md`
const TIERS = '<!-- memory tiers: see the inscribe skill -->'
const TITAN_BOOKKEEPING_KEYS = new Set([
  'check-cursor',
  'inscribe-cursor',
  'left-off',
])
const HEADINGS: Record<string, string> = {
  profile: 'Profile',
  preferences: 'Preferences',
  learnings: 'Know-how',
  workers: 'Workers',
}
const SECTION_ORDER = Object.keys(HEADINGS)
const LEGACY_PROJECT_ID = /^[a-f0-9]{64}$/

interface Learning {
  text: string
  at: string
  kind?: string
  until?: string
}

interface Entry {
  seq: number
  at: string
  key: string
  after: string | null
  confirmed?: string
  learning?: {
    kind?: string
    until?: string
    used?: string
  }
  importedLearnings?: Learning[]
  importedLearning?: Learning
  polisMove?: {
    polis: string
    entry: Entry
  }
  projectMove?: {
    project: string
    event: Entry
  }
}

interface Document {
  text: string
  at: string
  learnings: Learning[]
}

type Documents = Map<string, Document>

const home = othrysHome()

function folders({ path }: { path: string }): string[] {
  if (!existsSync(path)) {
    return []
  }

  return readdirSync(
    path,
    { withFileTypes: true },
  ).filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()
}

function readJsonLines<Line>({ path }: { path: string }): Line[] {
  if (!existsSync(path)) {
    return []
  }

  const text = readFileSync(
    path,
    'utf8',
  )

  if (text && !text.endsWith('\n')) {
    throw new TitanError({
      message: `Incomplete memory entry in ${path}`,
      code: 'LOG_CORRUPT',
    })
  }

  return text.split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Line)
}

const textLines = ({ text }: { text: string | null }) => [
  ...new Set((text ?? '').split('\n').map(line => line.trim())
    .filter(Boolean)),
]

function datedLearnings({
  known,
  entry,
}: {
  known: Learning[]
  entry: Entry
}): Learning[] {
  const reinforced = [
    ...(entry.learning?.used ?? '').split('\n'),
    entry.confirmed,
  ].filter(Boolean)
  const newestFirst = known.toSorted((
    a,
    b,
  ) => b.at.localeCompare(a.at))

  return textLines({ text: entry.after }).map(text => {
    const existing = newestFirst.find(line => line.text === text)

    if (existing) {
      return reinforced.includes(text) ? {
        ...existing,
        at: entry.at,
      } : existing
    }

    if (entry.learning?.kind === 'for-now') {
      return {
        text,
        at: entry.at,
        kind: 'for-now',
        until: entry.learning.until,
      }
    }

    return {
      text,
      at: entry.at,
    }
  })
}

function replay({
  entries,
  source,
}: {
  entries: Entry[]
  source: string
}): Documents {
  const documents: Documents = new Map()
  let expectedSequence = 1

  for (const entry of entries.toSorted((
    a,
    b,
  ) => (a?.seq ?? 0) - (b?.seq ?? 0))) {
    if (entry?.seq !== expectedSequence || typeof entry.key !== 'string'
      || typeof entry.at !== 'string' || (entry.after !== null && typeof entry.after !== 'string')) {
      throw new TitanError({
        message: `Invalid memory entry in ${source} at sequence ${expectedSequence}`,
        code: 'LOG_CORRUPT',
      })
    }

    expectedSequence++

    if (entry.after === null) {
      documents.delete(entry.key)
      continue
    }

    const imported = [
      ...entry.importedLearnings ?? [],
      ...entry.importedLearning ? [entry.importedLearning] : [],
    ]
    const known = [
      ...documents.get(entry.key)?.learnings ?? [],
      ...imported,
    ]
    documents.set(
      entry.key,
      {
        text: entry.after,
        at: entry.at,
        learnings: entry.key === 'learnings' ? datedLearnings({
          known,
          entry,
        }) : [],
      },
    )
  }

  return documents
}

const sentenceCase = ({ key }: { key: string }) => {
  const words = key.replace(
    /[-_]+/g,
    ' ',
  ).trim()

  return words.charAt(0).toUpperCase() + words.slice(1)
}

const day = ({ at }: { at: string }) => at.slice(
  0,
  10,
)

function learningMarker({
  line,
  document,
}: {
  line: string
  document: Document
}): string {
  const learning = document.learnings.find(dated => dated.text === line)

  if (learning?.kind === 'for-now') {
    const condition = learning.until ? ` (for now, until ${learning.until})` : ' (for now)'

    return `${condition} <!--p:${day(learning)}-->`
  }

  return ` <!--a:${day(learning ?? document)}-->`
}

const LIST_ITEM = /^\s*[-*+]\s/

function bullets({
  key,
  document,
}: {
  key: string
  document: Document
}): string[] {
  const lines = document.text.split('\n')

  return lines.flatMap((
    line,
    index,
  ) => {
    if (!line.trim()) {
      return []
    }

    const headsList = !LIST_ITEM.test(line) && LIST_ITEM.test(lines[index + 1] ?? '')

    if (headsList) {
      return [`### ${line.trim()}`]
    }

    const trimmed = line.trimEnd()
    const content = trimmed.trimStart()
    const indent = trimmed.slice(
      0,
      trimmed.length - content.length,
    )
    const text = content.replace(
      /^[-*+]\s+/,
      '',
    )
    const marker = key === 'learnings' ? learningMarker({
      line: line.trim(),
      document,
    }) : ''

    return [`${indent}- ${text}${marker}`]
  })
}

function markdown({
  title,
  documents,
}: {
  title: string
  documents: Documents
}): string {
  const rank = ({ key }: { key: string }) => {
    const index = SECTION_ORDER.indexOf(key)

    return index === -1 ? SECTION_ORDER.length : index
  }

  const sortedDocuments = [...documents].toSorted((
    [a],
    [b],
  ) => rank({ key: a }) - rank({ key: b }))
  const sections = sortedDocuments.map(([
    key,
    document,
  ]) => [
    `## ${Object.hasOwn(
      HEADINGS,
      key,
    ) ? HEADINGS[key] : sentenceCase({ key })}`,
    ...bullets({
      key,
      document,
    }),
  ].join('\n'))

  return `${[
    `# ${title}\n${TIERS}`,
    ...sections,
  ].join('\n\n')}\n`
}

function ownerDocuments(): {
  poleis: Map<string, Documents>
  projectMoves: Map<string, Entry[]>
} {
  const owner = join(
    home,
    'owner',
  )
  const logs = new Map<string, Entry[]>([
    [
      'shared',
      readJsonLines<Entry>({
        path: join(
          owner,
          'memory.jsonl',
        ),
      }),
    ],
  ])

  for (const polis of folders({
    path: join(
      owner,
      'poleis',
    ),
  })) {
    logs.set(
      polis,
      readJsonLines<Entry>({
        path: join(
          owner,
          'poleis',
          polis,
          'memory.jsonl',
        ),
      }),
    )
  }

  const localEntries = [...logs].flatMap(([
    polis,
    entries,
  ]) => entries.map(entry => ({
    polis,
    entry,
  })))
  const projectMoves = new Map<string, Entry[]>()

  for (const {
    polis,
    entry,
  } of localEntries) {
    const polisMove = entry?.polisMove
    const projectMove = entry?.projectMove

    if (polisMove) {
      const imported = polisMove.entry
      const validDestination = typeof polisMove.polis === 'string'
        && POLIS_NAME.test(polisMove.polis) && polisMove.polis !== polis
      const validImport = imported?.key === entry.key && typeof imported?.after === 'string'
        && !imported.polisMove && !imported.projectMove

      if (!validDestination || !validImport || entry.after !== null || projectMove) {
        throw new TitanError({
          message: `Invalid polis move in owner memory for polis ${polis} at sequence ${entry.seq}`,
          code: 'LOG_CORRUPT',
        })
      }

      const destination = logs.get(polisMove.polis) ?? []
      destination.push(imported)
      logs.set(
        polisMove.polis,
        destination,
      )
    }

    if (projectMove) {
      const validProject = typeof projectMove.project === 'string' && LEGACY_PROJECT_ID.test(projectMove.project)
      const imported = projectMove.event
      const validImport = entry.key === 'learnings' && imported?.key === 'learnings'
        && typeof imported.after === 'string' && !imported.polisMove && !imported.projectMove

      if (!validProject || !validImport) {
        throw new TitanError({
          message: `Invalid project move in owner memory for polis ${polis} at sequence ${entry.seq}`,
          code: 'LOG_CORRUPT',
        })
      }

      const destination = projectMoves.get(projectMove.project) ?? []
      destination.push(imported)
      projectMoves.set(
        projectMove.project,
        destination,
      )
    }
  }

  return {
    poleis: new Map([...logs].map(([
      polis,
      entries,
    ]) => [
      polis,
      replay({
        entries,
        source: `owner memory for polis ${polis}`,
      }),
    ])),
    projectMoves,
  }
}

interface TitanFact {
  at: string
  event?: {
    type?: string
    data?: {
      key?: string
      after?: unknown
      name?: string
    }
  }
}

function readTitan({ titanId }: { titanId: string }) {
  const path = join(
    home,
    'titans',
    titanId,
    'titan.log',
  )
  const facts = readJsonLines<TitanFact>({ path })
  let name = titanId
  const projects = new Map<string, string>()
  const memory: Documents = new Map()

  for (const fact of facts) {
    const data = fact.event?.data

    if (fact.event?.type === 'titan.configured' && data?.name) {
      name = data.name
    }

    if (fact.event?.type === 'titan.project') {
      const project = data?.after as {
        path: string
        name: string
      }
      projects.set(
        project.path,
        project.name,
      )
    }

    if (fact.event?.type !== 'titan.memory') {
      continue
    }

    if (typeof data?.key !== 'string' || typeof fact.at !== 'string'
      || (data.after !== null && typeof data.after !== 'string')) {
      throw new TitanError({
        message: `Invalid memory entry in Titan ${titanId} at ${fact.at}`,
        code: 'LOG_CORRUPT',
      })
    }

    if (TITAN_BOOKKEEPING_KEYS.has(data.key)) {
      continue
    }

    if (data.after === null) {
      memory.delete(data.key)
    } else {
      memory.set(
        data.key,
        {
          text: data.after,
          at: fact.at,
          learnings: [],
        },
      )
    }
  }

  return {
    titanId,
    name,
    projects,
    memory,
  }
}

async function projectNames({ titans }: {
  titans: ReturnType<typeof readTitan>[]
}): Promise<Map<string, Set<string>>> {
  const names = new Map<string, Set<string>>()
  const idsByPath = new Map<string, string>()

  for (const titan of titans) {
    for (const [
      path,
      name,
    ] of titan.projects) {
      const id = idsByPath.get(path) ?? await legacyProjectId({ path })
      idsByPath.set(
        path,
        id,
      )
      const aliases = names.get(id) ?? new Set<string>()
      aliases.add(name)
      names.set(
        id,
        aliases,
      )
    }
  }

  return names
}

const release = await claimServer()

try {
  const backup = join(
    home,
    'backups',
    `${MIGRATION}-${new Date().toISOString()
      .replaceAll(
        ':',
        '-',
      )}`,
  )

  for (const folder of [
    'owner',
    'projects',
    'titans',
  ]) {
    const source = join(
      home,
      folder,
    )

    if (existsSync(source)) {
      cpSync(
        source,
        join(
          backup,
          folder,
        ),
        { recursive: true },
      )
    }
  }

  if (existsSync(backup)) {
    recordBackup({
      home,
      path: backup,
      kind: 'memory-files',
    })
  }

  console.log(`Backed up owner, projects and titans to ${backup}`)

  const files: {
    file: string
    title: string
    documents: Documents
  }[] = []
  const owner = ownerDocuments()

  for (const [
    polis,
    documents,
  ] of owner.poleis) {
    files.push(polis === 'shared' ? {
      file: OWNER_FILE,
      title: 'Owner',
      documents,
    } : {
      file: polisFile({ polis }),
      title: `Polis ${polis}`,
      documents,
    })
  }

  const titanIds = folders({
    path: join(
      home,
      'titans',
    ),
  }).filter(titanId => existsSync(join(
    home,
    'titans',
    titanId,
    'titan.log',
  )))
  const titans = titanIds.map(titanId => readTitan({ titanId }))

  for (const titan of titans) {
    files.push({
      file: titanFile({ titanId: titan.titanId }),
      title: `Titan ${titan.name}`,
      documents: titan.memory,
    })
  }

  const names = await projectNames({ titans })
  const projectIds = new Set([
    ...folders({
      path: join(
        home,
        'projects',
      ),
    }),
    ...owner.projectMoves.keys(),
  ])
  const claimed = new Set(files.map(({ file }) => file))
  const unmatched = new Map<string, Documents>()

  for (const id of projectIds) {
    const entries = [
      ...readJsonLines<Entry>({
        path: join(
          home,
          'projects',
          id,
          'events.jsonl',
        ),
      }),
      ...owner.projectMoves.get(id) ?? [],
    ]
    const documents = replay({
      entries,
      source: `project memory for ${id}`,
    })

    if (!documents.size) {
      continue
    }

    const aliases = names.get(id)
    let needsFallback = !aliases?.size
    const destinations = new Set<string>()

    for (const name of aliases ?? []) {
      const file = projectFile({ project: { name } })

      if (destinations.has(file)) {
        continue
      }

      destinations.add(file)

      if (claimed.has(file)) {
        needsFallback = true
        continue
      }

      claimed.add(file)
      files.push({
        file,
        title: `Project ${name}`,
        documents,
      })
    }

    if (needsFallback) {
      unmatched.set(
        id,
        documents,
      )
    }
  }

  for (const [
    id,
    documents,
  ] of unmatched) {
    let file = `projects/${id}.md`

    for (let suffix = 1; claimed.has(file); suffix++) {
      file = `projects/${id}-${suffix}.md`
    }

    claimed.add(file)
    console.log(`Project ${id} matches no attached project name of its own; writing ${file}`)
    files.push({
      file,
      title: `Project ${id}`,
      documents,
    })
  }

  for (const {
    file,
    title,
    documents,
  } of files) {
    if (!documents.size) {
      console.log(`${file}: no memory to move`)
      continue
    }

    if (existsSync(memoryPath({ file }))) {
      console.log(`${file}: already exists, skipped`)
      continue
    }

    const text = markdown({
      title,
      documents,
    })
    saveMemory({
      file,
      text,
    })
    console.log(`${file}: written, ${documents.size} sections, ${Buffer.byteLength(text)} bytes`)
  }
} finally {
  release()
}
