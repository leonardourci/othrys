import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { titanFiles } from '#store/file-home.ts'
import { fileMemorySnapshot, type FileSegment } from '#store/file-memory.ts'
import type { FileSnapshot } from '#store/snapshot.ts'
import type { AcceptedFact } from '#store/file-memory.ts'
import type { LogPosition } from '#store/log.ts'
import { log } from './diagnostics.ts'
import type { NativeHome } from './native-home.ts'
import type { NativeState } from './native-state.ts'
import { NUMBERS_FILE } from './numbers-file.ts'

const CARD_STATE_FILE = 'state.json'
const CARD_RUNTIME_FILE = 'runtime.json'
const ACCEPTED_FILE = 'accepted.jsonl'
const VERSION = 1

type Open = ({ item }: { item: Record<string, unknown> }) => boolean

interface Rule {
  path: string[]
  keepInState?: Open
}

const CARD_HISTORIES: Rule[] = [
  {
    path: [
      'card',
      'steering',
    ],
    keepInState: ({ item }) => !item.ack,
  },
  {
    path: [
      'card',
      'replies',
    ],
    keepInState: ({ item }) => item.state === 'queued' || item.state === 'delivery_unknown',
  },
  {
    path: [
      'card',
      'asks',
    ],
    keepInState: ({ item }) => !item.answered,
  },
]

const TITAN_HISTORIES: Rule[] = [
  [
    'fields',
    'titanMessages',
  ],
  [
    'fields',
    'historyMilestones',
  ],
  [
    'fields',
    'upgrades',
  ],
  [
    'fields',
    'helper',
    'outcomes',
  ],
  [
    'fields',
    'helper',
    'handled',
  ],
  [
    'fields',
    'processedUpdates',
  ],
  ['inscriptions'],
  ['receipts'],
].map(path => ({ path }))

interface Pointer {
  count: number
  file: string
  prefixBytes: number
}

const knownLines = new Map<string, Map<string, string>>()

function loadLines({
  path,
  prefixBytes,
}: {
  path: string
  prefixBytes?: number
}): Map<string, string> {
  const lines = new Map<string, string>()

  if (!existsSync(path)) {
    if (prefixBytes !== undefined) {
      throw new Error(`Missing history file ${path}`)
    }

    return lines
  }

  const content = readFileSync(path)
  const prefix = content.subarray(
    0,
    prefixBytes,
  )

  if (prefixBytes !== undefined && (prefix.length !== prefixBytes
    || prefix.at(-1) !== 0x0a)) {
    throw new Error(`Incomplete history prefix in ${path}`)
  }

  for (const line of prefix.toString('utf8')
    .split('\n')) {
    if (line === '') {
      continue
    }

    const [
      key,
      item,
    ] = JSON.parse(line) as [string | number, unknown?]

    if (item === undefined) {
      lines.delete(String(key))
    } else {
      lines.set(
        String(key),
        JSON.stringify(item),
      )
    }
  }

  return lines
}

function endsCleanly({ path }: { path: string }): boolean {
  const size = existsSync(path) ? statSync(path).size : 0

  if (!size) {
    return true
  }

  const fd = openSync(
    path,
    'r',
  )
  const last = Buffer.alloc(1)

  try {
    readSync(
      fd,
      last,
      0,
      1,
      size - 1,
    )
  } finally {
    closeSync(fd)
  }

  return last[0] === 0x0a
}

function repairHistoryTail({ path }: { path: string }): void {
  if (!endsCleanly({ path })) {
    knownLines.delete(path)
    const content = readFileSync(path)
    truncateSync(
      path,
      content.lastIndexOf(0x0a) + 1,
    )
  }
}

function appendChangedHistory({
  path,
  entries,
  list,
}: {
  path: string
  entries: [string | number, unknown][]
  list: boolean
}): void {
  repairHistoryTail({ path })
  let known = knownLines.get(path)

  if (!known) {
    known = loadLines({ path })
    knownLines.set(
      path,
      known,
    )
  }

  let text = ''
  const changed = new Map<string, string>()

  for (const [
    key,
    item,
  ] of entries) {
    const json = JSON.stringify(item)

    if (known.get(String(key)) !== json) {
      changed.set(
        String(key),
        json,
      )
      text += `${JSON.stringify([
        key,
        item,
      ])}\n`
    }
  }

  const present = new Set(entries.map(([key]) => String(key)))
  const removed = list ? [] : [...known.keys()].filter(key => !present.has(key))

  for (const key of removed) {
    text += `${JSON.stringify([key])}\n`
  }

  if (text) {
    knownLines.delete(path)
    appendFileSync(
      path,
      text,
      { mode: 0o600 },
    )

    for (const key of removed) {
      known.delete(key)
    }

    for (const [
      key,
      json,
    ] of changed) {
      known.set(
        key,
        json,
      )
    }

    knownLines.set(
      path,
      known,
    )
  }
}

const parentOf = ({
  root,
  path,
}: {
  root: Record<string, unknown>
  path: string[]
}) => path.slice(
  0,
  -1,
).reduce<Record<string, unknown> | undefined>(
  (
    node,
    key,
  ) => node?.[key] as Record<string, unknown> | undefined,
  root,
)

function separateHistory({
  state,
  rules,
  dir,
}: {
  state: Record<string, unknown>
  rules: Rule[]
  dir: string
}): Record<string, unknown> {
  const slim = structuredClone(state)
  const histories: Record<string, Pointer> = {}

  for (const {
    path,
    keepInState,
  } of rules) {
    const parent = parentOf({
      root: slim,
      path,
    })
    const last = path.at(-1)

    if (!last) {
      continue
    }

    const value = parent?.[last]

    if (!parent || !value) {
      continue
    }

    const name = path.join('.')
    const file = `${name}.jsonl`
    const list = Array.isArray(value)
    const entries: [string | number, unknown][] = list
      ? value.map((
        item,
        index,
      ) => [
        index,
        item,
      ])
      : Object.entries(value)

    const historyPath = join(
      dir,
      file,
    )

    if (!entries.length && (list || !existsSync(historyPath))) {
      continue
    }

    appendChangedHistory({
      path: historyPath,
      entries,
      list,
    })

    if (!entries.length) {
      continue
    }

    histories[name] = {
      count: entries.length,
      file,
      prefixBytes: statSync(historyPath).size,
    }
    const retained = list
      ? (value as Record<string, unknown>[]).filter(item => keepInState?.({ item }))
      : {}
    parent[last] = retained
  }

  return {
    ...slim,
    histories,
  }
}

function replaceDerivedFileWithoutSync({
  path,
  text,
}: {
  path: string
  text: string
}): void {
  const stage = `${path}.${randomUUID()}.next`

  try {
    writeFileSync(
      stage,
      text,
      { mode: 0o600 },
    )
    renameSync(
      stage,
      path,
    )
  } finally {
    rmSync(
      stage,
      { force: true },
    )
  }
}

const writtenAccepted = new Map<string, {
  inode: number
  size: number
  ids: Set<string>
}>()

function appendNewAccepted({
  dir,
  accepted,
}: {
  dir: string
  accepted: ReadonlyMap<string, Readonly<AcceptedFact>>
}): Record<string, Pointer> {
  if (!accepted.size) {
    return {}
  }

  const path = join(
    dir,
    ACCEPTED_FILE,
  )
  const file = statSync(
    path,
    { throwIfNoEntry: false },
  )
  const cached = writtenAccepted.get(path)
  let ids: Set<string>

  if (cached && file && cached.inode === file.ino && cached.size === file.size) {
    ids = cached.ids
  } else {
    writtenAccepted.delete(path)
    repairHistoryTail({ path })
    ids = new Set(loadLines({ path }).keys())
  }

  let text = ''
  const added: string[] = []

  for (const [
    id,
    fact,
  ] of accepted) {
    if (!ids.has(id)) {
      added.push(id)
      text += `${JSON.stringify([
        id,
        [
          fact.n,
          fact.at,
          fact.digest,
        ],
      ])}\n`
    }
  }

  if (text) {
    writtenAccepted.delete(path)
    appendFileSync(
      path,
      text,
      { mode: 0o600 },
    )

    for (const id of added) {
      ids.add(id)
    }
  }

  const {
    ino,
    size,
  } = statSync(path)
  writtenAccepted.set(
    path,
    {
      inode: ino,
      size,
      ids,
    },
  )

  return {
    accepted: {
      count: accepted.size,
      file: ACCEPTED_FILE,
      prefixBytes: size,
    },
  }
}

function writeSavedStateFiles({
  dir,
  savedState,
  accepted,
  worker,
  workerIdentity,
  rules,
  positions,
  key,
  written,
}: {
  dir: string
  savedState: NativeState
  accepted: ReadonlyMap<string, Readonly<AcceptedFact>>
  worker: number
  workerIdentity?: string
  rules: Rule[]
  positions: Record<string, LogPosition>
  key: string
  written: Map<string, string>
}): void {
  const separated = separateHistory({
    state: { ...savedState },
    rules,
    dir,
  })
  const text = JSON.stringify({
    ...separated,
    histories: {
      ...separated.histories as Record<string, Pointer>,
      ...appendNewAccepted({
        dir,
        accepted,
      }),
    },
  })
  const runtime = JSON.stringify({
    version: VERSION,
    positions: Object.fromEntries(Object.entries(positions).map(([
      name,
      {
        n,
        bytes,
      },
    ]) => [
      name,
      {
        n,
        bytes,
      },
    ])),
    worker,
    workerIdentity,
    stateHash: createHash('sha1').update(text)
      .digest('hex'),
  })

  if (written.get(key) === runtime) {
    return
  }

  replaceDerivedFileWithoutSync({
    path: join(
      dir,
      CARD_RUNTIME_FILE,
    ),
    text: `${runtime}\n`,
  })
  replaceDerivedFileWithoutSync({
    path: join(
      dir,
      CARD_STATE_FILE,
    ),
    text: `${text}\n`,
  })
  written.set(
    key,
    runtime,
  )
}

export function writeCardFiles({
  home,
  task,
  written,
}: {
  home: NativeHome
  task: string
  written: Map<string, string>
}): void {
  const located = home.files.locateTask({ task })

  if (!located) {
    return
  }

  try {
    const saved = home.files.saved({
      titan: located.titan,
      task,
    })

    if (!saved?.value || saved.issue) {
      return
    }

    writeSavedStateFiles({
      dir: located.dir,
      savedState: saved.value,
      accepted: saved.accepted,
      worker: saved.worker,
      workerIdentity: saved.workerIdentity,
      rules: CARD_HISTORIES,
      positions: {
        task: saved.position,
        activity: home.activityLog({ dir: located.dir }).position,
      },
      key: task,
      written,
    })
  } catch (error) {
    written.delete(task)
    log({
      level: 'error',
      operation: 'card.files',
      titanId: located.titan,
      taskId: task,
      error,
    })
  }
}

export function writeTitanFiles({
  home,
  titan,
  written,
}: {
  home: NativeHome
  titan: string
  written: Map<string, string>
}): void {
  const dir = titanFiles({
    home: home.path,
    titan,
  })

  try {
    const saved = home.files.saved({ titan })

    if (!saved?.value || saved.issue) {
      return
    }

    writeSavedStateFiles({
      dir,
      savedState: saved.value,
      accepted: saved.accepted,
      worker: saved.worker,
      workerIdentity: saved.workerIdentity,
      rules: TITAN_HISTORIES,
      positions: {
        titan: saved.position,
        activity: home.activityLog({ dir }).position,
      },
      key: titan,
      written,
    })
  } catch (error) {
    written.delete(titan)
    log({
      level: 'error',
      operation: 'titan.files',
      titanId: titan,
      error,
    })
  }
}

export function readSavedStateWithHistory({ dir }: { dir: string }): NativeState {
  const state = JSON.parse(readFileSync(
    join(
      dir,
      CARD_STATE_FILE,
    ),
    'utf8',
  )) as NativeState & { histories?: Record<string, Pointer> }

  if (!state.histories) {
    throw new Error('Saved state is missing its history pointers')
  }

  for (const [
    name,
    {
      count,
      file,
      prefixBytes,
    },
  ] of Object.entries<Pointer>(state.histories)) {
    const lines = loadLines({
      path: join(
        dir,
        file,
      ),
      prefixBytes,
    })
    const path = name.split('.')
    const parent = parentOf({
      root: state as Record<string, unknown>,
      path,
    })
    const last = path.at(-1)

    if (!last || !parent) {
      throw new Error(`Saved state is missing the history field ${name}`)
    }

    const list = Array.isArray(parent[last])

    if (!list && lines.size !== count) {
      throw new Error(`History ${file} has ${lines.size} items, expected ${count}`)
    }

    parent[last] = list
      ? Array.from(
        { length: count },
        (
          _,
          index,
        ) => {
          const item = lines.get(String(index))

          if (item === undefined) {
            throw new Error(`History ${file} is missing item ${index}`)
          }

          return JSON.parse(item) as unknown
        },
      )
      : Object.fromEntries([...lines].map(([
        key,
        json,
      ]) => [
        key,
        JSON.parse(json),
      ]))
  }

  delete state.histories

  return state
}

const DERIVED_FILES = new Set([
  CARD_STATE_FILE,
  CARD_RUNTIME_FILE,
  NUMBERS_FILE,
  `${NUMBERS_FILE}.next`,
  ACCEPTED_FILE,
  ...[
    ...CARD_HISTORIES,
    ...TITAN_HISTORIES,
  ].map(({ path }) => `${path.join('.')}.jsonl`),
])

export function isSavedStateOutput({ filename }: { filename?: string }): boolean {
  if (filename === undefined) {
    return false
  }

  const isStagedState = filename.endsWith('.next') && [
    CARD_STATE_FILE,
    CARD_RUNTIME_FILE,
  ]
    .some(file => filename.startsWith(`${file}.`))

  return DERIVED_FILES.has(filename) || isStagedState
}

type AcceptedRow = [number, string, string]

interface SavedRuntime {
  version: number
  positions: Record<string, LogPosition>
  worker: number
  workerIdentity?: string
  stateHash: string
}

function validPosition({ position }: { position: unknown }): boolean {
  const {
    n,
    bytes,
  } = (position ?? {}) as Partial<LogPosition>

  return Number.isSafeInteger(n) && Number.isSafeInteger(bytes)
}

// A segment is used only when its pair is whole: the state file matches the hash its runtime file recorded and every
// history it points to is read up to the recorded prefix. Anything else is left to be rebuilt from the log.
function segmentFromStateFiles({
  dir,
  log: logName,
}: {
  dir: string
  log: 'titan' | 'task'
}): FileSegment<NativeState> | undefined {
  try {
    const runtime = JSON.parse(readFileSync(
      join(
        dir,
        CARD_RUNTIME_FILE,
      ),
      'utf8',
    )) as SavedRuntime
    const text = readFileSync(
      join(
        dir,
        CARD_STATE_FILE,
      ),
      'utf8',
    )
    const position = runtime.positions?.[logName] as LogPosition

    const whole = runtime.version === VERSION && validPosition({ position })
      && Number.isSafeInteger(runtime.worker)
      && createHash('sha1').update(text.trimEnd())
        .digest('hex') === runtime.stateHash

    if (!whole) {
      return undefined
    }

    const {
      accepted,
      ...value
    } = readSavedStateWithHistory({ dir }) as NativeState & {
      accepted?: Record<string, AcceptedRow>
    }

    return {
      value,
      position,
      accepted: new Map(Object.entries(accepted ?? {}).map(([
        id,
        [
          n,
          at,
          digest,
        ],
      ]) => [
        id,
        {
          id,
          n,
          at,
          digest,
        },
      ])),
      worker: runtime.worker,
      ...runtime.workerIdentity === undefined ? {} : { workerIdentity: runtime.workerIdentity },
    }
  } catch {
    return undefined
  }
}

export function snapshotFromStateFiles({ dir }: { dir: string }): FileSnapshot | undefined {
  const titan = segmentFromStateFiles({
    dir,
    log: 'titan',
  })

  if (!titan) {
    return undefined
  }

  const tasksDir = join(
    dir,
    'tasks',
  )
  const tasks = new Map<string, FileSegment<NativeState>>()

  for (const name of existsSync(tasksDir) ? readdirSync(tasksDir) : []) {
    const segment = segmentFromStateFiles({
      dir: join(
        tasksDir,
        name,
      ),
      log: 'task',
    })

    if (segment) {
      tasks.set(
        name,
        segment,
      )
    }
  }

  return fileMemorySnapshot({
    memory: {
      titan,
      tasks,
    },
    at: new Date().toISOString(),
  })
}
