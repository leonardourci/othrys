import { copyReleased, ranInReleasedCopy } from '#projects/copy-pool.ts'
import { isFolder } from '#store/folders.ts'
import type { Card } from '#tasks/model.ts'

const taskFolder = ({ card }: { card: Card }): string | undefined => {
  if (!card.copy) {
    return card.folder
  }

  return copyReleased({ copy: card.copy }) ? undefined : card.copy.path
}

export function sessionFolder({ card }: { card: Card }): string | undefined {
  if (ranInReleasedCopy({ card })) {
    return undefined
  }

  return [
    card.agent?.cwd,
    taskFolder({ card }),
  ].find(path => path && isFolder({ path }))
}
