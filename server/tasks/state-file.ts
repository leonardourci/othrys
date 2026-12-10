import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '#core/diagnostics.ts'
import type { TitanState } from '#core/model.ts'
import { taskFiles } from '#store/file-home.ts'
import { replaceFile } from '#store/storage.ts'
import { taskStateLines } from '#titan/digest.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Card } from './model.ts'

export const STATE_FILE = 'state.md'

function taskStateText({
  state,
  card,
}: {
  state: TitanState
  card: Card
}): string {
  const lines = taskStateLines({
    state,
    card,
  })

  for (const item of card.branches ?? []) {
    lines.push(`branch: ${item.repository} ${item.branch}`)
  }

  if (card.copy && card.copy.state !== 'removed') {
    lines.push(`copy: ${card.copy.path}`)
  }

  return `# ${card.title}\n\n${lines.map(line => `- ${line}`).join('\n')}\n`
}

function matchesTaskState({
  path,
  text,
}: {
  path: string
  text: string
}): boolean {
  try {
    return readFileSync(path).equals(Buffer.from(text))
  } catch (error) {
    log({
      level: 'warn',
      operation: 'task.state-file.read',
      error,
    })

    return false
  }
}

export function writeTaskStates({
  home,
  titan,
  state,
  written,
}: {
  home: string
  titan: string
  state: TitanState
  written: Map<string, string>
}): void {
  for (const card of Object.values(state.cards)) {
    if (card.id === TITAN_CARD) {
      continue
    }

    const folder = taskFiles({
      home,
      titan,
      task: card.id,
    })

    const path = join(
      folder,
      STATE_FILE,
    )

    try {
      const text = taskStateText({
        state,
        card,
      })

      const current = lstatSync(
        path,
        { throwIfNoEntry: false },
      )

      const previous = written.get(card.id)
      const unchanged = current?.isFile()
        && (previous === undefined ? matchesTaskState({
          path,
          text,
        }) : previous === text)

      if (unchanged) {
        written.set(
          card.id,
          text,
        )

        continue
      }

      replaceFile({
        path,
        text,
      })

      written.set(
        card.id,
        text,
      )
    } catch (error) {
      written.delete(card.id)
      log({
        level: 'error',
        operation: 'task.state-file',
        titanId: titan,
        taskId: card.id,
        error,
      })
    }
  }
}
