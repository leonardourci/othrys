import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { titanFiles } from '#store/file-home.ts'
import type { LogPosition } from '#store/log.ts'
import { log } from './diagnostics.ts'
import type { NativeHome } from './native-home.ts'

export const CARD_STATE_FILE = 'state.json'
export const CARD_RUNTIME_FILE = 'runtime.json'
const VERSION = 1

type Open = ({ item }: { item: Record<string, unknown> }) => boolean

interface Rule {
  path: string[]
  // Items that stay in state.json because they are still current; the rest only live in the history file.
  open?: Open
}

// Everything that grows with history lives in an append-only file; state.json keeps the open items and a pointer.
const CARD_RULES: Rule[] = [
  {
    path: [
      'card',
      'steering',
    ],
    open: ({ item }) => !item.ack,
  },
  {
    path: [
      'card',
      'replies',
    ],
    open: ({ item }) => item.state === 'queued' || item.state === 'delivery_unknown',
  },
  {
    path: [
      'card',
      'asks',
    ],
    open: ({ item }) => !item.answered,
  },
]

const TITAN_RULES: Rule[] = [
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
}

const knownLines = new Map<string, Map<string, string>>()

function loadLines({ path }: { path: string }): Map<string, string> {
  const lines = new Map<string, string>()

  if (existsSync(path)) {
    for (const line of readFileSync(
      path,
      'utf8',
    ).split('\n')) {
      if (line) {
        const [
          key,
          item,
        ] = JSON.parse(line) as [string | number, unknown]
        lines.set(
          String(key),
          JSON.stringify(item),
        )
      }
    }
  }

  return lines
}

// Appends each item that is new or changed since its last line; a file is never rewritten.
function appendHistory({
  path,
  entries,
}: {
  path: string
  entries: [string | number, unknown][]
}): void {
  let known = knownLines.get(path)

  if (!known) {
    known = loadLines({ path })
    knownLines.set(
      path,
      known,
    )
  }

  let text = ''

  for (const [
    key,
    item,
  ] of entries) {
    const json = JSON.stringify(item)

    if (known.get(String(key)) !== json) {
      known.set(
        String(key),
        json,
      )
      text += `${JSON.stringify([
        key,
        item,
      ])}\n`
    }
  }

  if (text) {
    appendFileSync(
      path,
      text,
      { mode: 0o600 },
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

// Moves each rule's list or map into its history file and leaves the open items and a pointer in the returned state.
function slimState({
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
    open,
  } of rules) {
    const parent = parentOf({
      root: slim,
      path,
    })
    const last = path.at(-1)!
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

    if (!entries.length) {
      continue
    }

    appendHistory({
      path: join(
        dir,
        file,
      ),
      entries,
    })
    histories[name] = {
      count: entries.length,
      file,
    }
    parent[last] = list ? (value as Record<string, unknown>[]).filter(item => open?.({ item })) : {}
  }

  return {
    ...slim,
    histories,
  }
}

// Derived from the logs and never synced: the logs stay the truth and a bad copy is rebuilt from them.
function writeUnsynced({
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

// `state.json` is the saved state: the fold of the logs, never the in-memory state with unsaved observations.
// `runtime.json` records the log positions that state reflects and the hash of the state file it pairs with.
function persist({
  dir,
  state,
  rules,
  positions,
  key,
  written,
}: {
  dir: string
  state: unknown
  rules: Rule[]
  positions: Record<string, LogPosition>
  key: string
  written: Map<string, string>
}): void {
  const text = JSON.stringify(slimState({
    state: state as Record<string, unknown>,
    rules,
    dir,
  }))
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
    stateHash: createHash('sha1').update(text)
      .digest('hex'),
  })

  if (written.get(key) === runtime) {
    return
  }

  writeUnsynced({
    path: join(
      dir,
      CARD_RUNTIME_FILE,
    ),
    text: `${runtime}\n`,
  })
  writeUnsynced({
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
    const saved = home.files.value({
      titan: located.titan,
      task,
    })
    const position = home.files.positions({ titan: located.titan })?.tasks.get(task)?.position

    if (!saved?.state || saved.issue || !position) {
      return
    }

    persist({
      dir: located.dir,
      state: saved.state,
      rules: CARD_RULES,
      positions: {
        task: position,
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
    const saved = home.files.value({ titan })
    const position = home.files.positions({ titan })?.position

    if (!saved?.state || saved.issue || !position) {
      return
    }

    persist({
      dir,
      state: saved.state,
      rules: TITAN_RULES,
      positions: {
        titan: position,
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

// The full saved state: state.json with each history read back from its append-only file.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the state is read back as plain JSON.
export function readCardState({ dir }: { dir: string }): Record<string, any> {
  const state = JSON.parse(readFileSync(
    join(
      dir,
      CARD_STATE_FILE,
    ),
    'utf8',
  ))

  for (const [
    name,
    {
      count,
      file,
    },
  ] of Object.entries<Pointer>(state.histories)) {
    const lines = loadLines({
      path: join(
        dir,
        file,
      ),
    })
    const path = name.split('.')
    const parent = parentOf({
      root: state,
      path,
    })!
    const last = path.at(-1)!
    parent[last] = Array.isArray(parent[last])
      ? Array.from(
        { length: count },
        (
          _,
          index,
        ) => JSON.parse(lines.get(String(index))!),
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
  'numbers.log',
])

// The server writes these itself; a change to one must not wake the pump that wrote it.
export function isDerivedFile({ filename }: { filename?: string }): boolean {
  return filename !== undefined
    && (DERIVED_FILES.has(filename) || filename.endsWith('.jsonl') || filename.endsWith('.next'))
}
