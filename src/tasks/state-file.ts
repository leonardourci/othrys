import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TitanState } from '#app/model.ts'
import { taskFiles } from '#store/file-home.ts'
import { replaceFile } from '#store/storage.ts'
import { taskStateLines } from '#titan/digest.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Card } from './model.ts'

export const STATE_FILE = 'state.md'

export function taskStateText({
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

// Rewrites each task's state.md whose text changed; written keeps the last text per task so unchanged tasks cost no read.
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

    if (!existsSync(folder)) {
      continue
    }

    const path = join(
      folder,
      STATE_FILE,
    )
    const text = taskStateText({
      state,
      card,
    })
    const known = written.get(path) ?? (existsSync(path) ? readFileSync(
      path,
      'utf8',
    ) : undefined)

    if (known !== text) {
      replaceFile({
        path,
        text,
      })
    }

    written.set(
      path,
      text,
    )
  }
}
