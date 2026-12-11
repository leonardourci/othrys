import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from './diagnostics.ts'
import type { NativeHome } from './native-home.ts'

export const CARD_STATE_FILE = 'state.json'
export const CARD_RUNTIME_FILE = 'runtime.json'
const VERSION = 1

// Lists that grow with a card's history live in append-only files; state.json keeps the open items and a pointer.
const HISTORIES: Record<string, ({ item }: { item: Record<string, unknown> }) => boolean> = {
  steering: ({ item }) => !item.ack,
  replies: ({ item }) => item.state === 'queued' || item.state === 'delivery_unknown',
  asks: ({ item }) => !item.answered,
}

const knownLines = new Map<string, Map<number, string>>()

function loadLines({ path }: { path: string }): Map<number, string> {
  const lines = new Map<number, string>()

  if (existsSync(path)) {
    for (const line of readFileSync(
      path,
      'utf8',
    ).split('\n')) {
      if (line) {
        const [
          index,
          item,
        ] = JSON.parse(line) as [number, unknown]
        lines.set(
          index,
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
  items,
  known,
}: {
  path: string
  items: unknown[]
  known: Map<number, string>
}): number {
  let text = ''

  items.forEach((
    item,
    index,
  ) => {
    const json = JSON.stringify(item)

    if (known.get(index) !== json) {
      known.set(
        index,
        json,
      )
      text += `${JSON.stringify([
        index,
        item,
      ])}\n`
    }
  })

  if (text) {
    appendFileSync(
      path,
      text,
      { mode: 0o600 },
    )
  }

  return Buffer.byteLength(text)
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

// `state.json` is the card's saved state: the fold of its logs, never the in-memory state with unsaved observations.
// `runtime.json` records the log positions that state reflects and the hash of the state file it pairs with.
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

    const card: Record<string, unknown> = { ...saved.state.card }
    const histories: Record<string, {
      count: number
      file: string
    }> = {}

    for (const [
      field,
      open,
    ] of Object.entries(HISTORIES)) {
      const items = (card[field] ?? []) as unknown[]
      const file = `${field}.jsonl`
      const path = join(
        located.dir,
        file,
      )
      let known = knownLines.get(path)

      if (!known) {
        known = loadLines({ path })
        knownLines.set(
          path,
          known,
        )
      }

      appendHistory({
        path,
        items,
        known,
      })

      if (items.length) {
        histories[field] = {
          count: items.length,
          file,
        }
        card[field] = (items as Record<string, unknown>[]).filter(item => open({ item }))
      }
    }

    const state = JSON.stringify({
      ...saved.state,
      card,
      histories,
    })
    const activity = home.activityLog({ dir: located.dir }).position
    const runtime = JSON.stringify({
      version: VERSION,
      positions: {
        task: {
          n: position.n,
          bytes: position.bytes,
        },
        activity: {
          n: activity.n,
          bytes: activity.bytes,
        },
      },
      stateHash: createHash('sha1').update(state)
        .digest('hex'),
    })

    if (written.get(task) === runtime) {
      return
    }

    writeUnsynced({
      path: join(
        located.dir,
        CARD_RUNTIME_FILE,
      ),
      text: `${runtime}\n`,
    })
    writeUnsynced({
      path: join(
        located.dir,
        CARD_STATE_FILE,
      ),
      text: `${state}\n`,
    })
    written.set(
      task,
      runtime,
    )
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

// The full saved state: state.json with each history's latest items read back from its append-only file.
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
    field,
    {
      count,
      file,
    },
  ] of Object.entries<{
      count: number
      file: string
    }>(state.histories)) {
    const lines = loadLines({
      path: join(
        dir,
        file,
      ),
    })
    state.card[field] = Array.from(
      { length: count },
      (
        _,
        index,
      ) => JSON.parse(lines.get(index)!),
    )
  }

  delete state.histories

  return state
}
