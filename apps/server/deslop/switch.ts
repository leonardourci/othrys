import { readSettingsFile } from '#settings/file.ts'
import type { Card } from '#tasks/model.ts'

// A task's own choice always wins. Without one, a project or a Titan that is switched off takes the reviews away.
export function deslopOn({
  titanId,
  card,
}: {
  titanId: string
  card: Card
}): boolean {
  if (card.deslop) {
    return card.deslop === 'on'
  }

  const { document } = readSettingsFile()
  const project = card.project === undefined ? undefined : document.projects[card.project]

  return project?.deslop !== false && document.titans[titanId]?.deslop !== false
}
