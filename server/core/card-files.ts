import { createHash, randomUUID } from 'node:crypto'
import { renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from './diagnostics.ts'
import type { NativeHome } from './native-home.ts'

export const CARD_STATE_FILE = 'state.json'
export const CARD_RUNTIME_FILE = 'runtime.json'
const VERSION = 1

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

    const state = JSON.stringify(saved.state)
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
