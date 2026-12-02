// Moves memory from the old logs to the Markdown files under <home>/memory: owner/memory.jsonl and
// owner/poleis/<polis>/memory.jsonl, projects/<id>/events.jsonl and the titan.memory facts in each titan.log.
// Run it by hand with the server stopped. The server no longer reads those logs; they stay, with a backup.
// A memory file that already exists is left alone, so a second run writes nothing.
import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { claimServer } from '#app/server-state.ts'
import { othrysHome } from '#store/paths.ts'
import { memoryPath, polisFile, projectFile, saveMemory, titanFile } from '#memory/files.ts'
import { OWNER_FILE } from '#memory/names.ts'
import { projectIdentity } from './project-identity.ts'

const MIGRATION = 'memory-files'
const TIERS = '<!-- memory tiers: see the inscribe skill -->'
// Titan state the old memory held, not memory.
const BOOKKEEPING = new Set([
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

interface Learning {
  text: string
  at: string
  kind?: string
  until?: string
}

// One saved change of a document, in the shape the owner and project logs share.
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

  return readFileSync(
    path,
    'utf8',
  ).split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Line)
}

const textLines = ({ text }: { text: string | null }) => [
  ...new Set((text ?? '').split('\n').map(line => line.trim())
    .filter(Boolean)),
]

// The old learnings dating: a new line is dated by its save, a confirmed or used line by that change, others keep theirs.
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

// Set the document named by each entry's key to its after text, or remove it when after is null, in seq order.
function replay({ entries }: { entries: Entry[] }): Documents {
  const documents: Documents = new Map()

  for (const entry of entries.toSorted((
    a,
    b,
  ) => a.seq - b.seq)) {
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

// A learning ages from its last confirmation; one held only for now perishes and keeps its condition.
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

const BULLET = /^(\s*)(?:[-*+]\s+)?(.*)$/
const LIST_ITEM = /^\s*[-*+]\s/

// One bullet per existing line, verbatim; a nested bullet keeps its indent, and a plain line that heads a list stays its heading.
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

    const [
      ,
      indent,
      text,
    ] = BULLET.exec(line.trimEnd())!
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

  const keys = [...documents.keys()].toSorted((
    a,
    b,
  ) => rank({ key: a }) - rank({ key: b }))
  const sections = keys.map(key => [
    `## ${HEADINGS[key] ?? sentenceCase({ key })}`,
    ...bullets({
      key,
      document: documents.get(key)!,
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

  // A move commits once in its source log; its destination entry replays in the destination polis.
  for (const entry of [...logs.values()].flat()) {
    if (!entry.polisMove) {
      continue
    }

    const destination = logs.get(entry.polisMove.polis) ?? []
    destination.push(entry.polisMove.entry)
    logs.set(
      entry.polisMove.polis,
      destination,
    )
  }

  const projectMoves = new Map<string, Entry[]>()

  for (const entry of [...logs.values()].flat()) {
    if (!entry.projectMove) {
      continue
    }

    projectMoves.set(
      entry.projectMove.project,
      [
        ...projectMoves.get(entry.projectMove.project) ?? [],
        entry.projectMove.event,
      ],
    )
  }

  return {
    poleis: new Map([...logs].map(([
      polis,
      entries,
    ]) => [
      polis,
      replay({ entries }),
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

// The facts of one titan.log that the move needs: its name, the projects it attached and its memory.
function readTitan({ titanId }: { titanId: string }) {
  const lines = readFileSync(
    join(
      home,
      'titans',
      titanId,
      'titan.log',
    ),
    'utf8',
  ).split('\n')
  // A torn last line was never acknowledged.
  const facts = lines.slice(
    0,
    -1,
  ).filter(Boolean)
    .map(line => JSON.parse(line) as TitanFact)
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

    if (fact.event?.type !== 'titan.memory' || !data?.key || BOOKKEEPING.has(data.key)) {
      continue
    }

    if (data.after === null) {
      memory.delete(data.key)
    } else {
      memory.set(
        data.key,
        {
          text: String(data.after),
          at: fact.at,
          learnings: [],
        },
      )
    }
  }

  return {
    name,
    projects,
    memory,
  }
}

// Project memory is filed by the hash of its Git identity; the Titans' attached projects name it.
async function projectNames({ titans }: {
  titans: ReturnType<typeof readTitan>[]
}): Promise<Map<string, string>> {
  const paths = new Map(titans.flatMap(titan => [...titan.projects]))
  const names = new Map<string, string>()

  for (const [
    path,
    name,
  ] of paths) {
    const { id } = await projectIdentity({ path })
    names.set(
      id,
      name,
    )
  }

  return names
}

const release = claimServer()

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

  for (const [
    index,
    titan,
  ] of titans.entries()) {
    files.push({
      file: titanFile({ titanId: titanIds[index]! }),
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
    const name = names.get(id)
    const named = name ? projectFile({ project: { name } }) : undefined
    // An unknown project, or one whose name another project already took, keeps its id.
    const file = named && !claimed.has(named) ? named : `projects/${id}.md`

    if (file !== named) {
      console.log(`Project ${id}${name ? ` (${name})` : ''} matches no attached project name of its own; writing ${file}`)
    }

    claimed.add(file)
    files.push({
      file,
      title: `Project ${name ?? id}`,
      documents: replay({ entries }),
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
