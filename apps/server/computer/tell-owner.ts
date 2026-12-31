import { randomUUID } from 'node:crypto'
import { sayInChat } from '#messages/say-in-chat.ts'
import type { SettingsDocument } from '#settings/file.ts'
import { PAGE_ACTOR } from '#titan/actors.ts'

// KEEP: Agents may edit the settings too, so what gives them more of the computer never happens unseen.
export async function tellOwner({
  before,
  after,
  actor,
  titans,
}: {
  before: SettingsDocument
  after: SettingsDocument
  actor: string
  titans: string[]
}): Promise<void> {
  if (actor === PAGE_ACTOR) {
    return
  }

  const opened = before.global.neverOpen.filter(entry => !after.global.neverOpen.includes(entry))

  for (const titanId of titans.filter(id => after.titans[id]?.computer)) {
    const lines = [
      before.titans[titanId]?.computer ? undefined : 'Computer use was switched on for this Titan, not from this page.',
      opened.length ? `Agents that control windows may open this again, taken off the list not from this page: ${opened.join(', ')}.` : undefined,
    ].filter(line => line !== undefined)

    if (lines.length) {
      await sayInChat({
        titanId,
        id: randomUUID(),
        text: `${lines.join(' ')} You can change it in Settings > Computer use.`,
      })
    }
  }
}
