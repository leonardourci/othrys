import { commit, type Output } from '#cli/cli-support.ts'
import type { Meta } from '#cli/command-meta.ts'
import { updateSettingsFile, type SettingsDocument } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { findCard } from '#tasks/push-rules.ts'
import { titanEvent } from '#titan/titan.ts'

export type TaskChoice = 'on' | 'off' | null

// Only "off" is written: switched on is how every project and Titan starts.
function setSwitch({
  held,
  on,
}: {
  held?: { deslop?: boolean }
  on: boolean
}): void {
  if (!held) {
    throw new TitanError({
      message: 'there is no such project or Titan in settings.json',
      code: 'NOT_FOUND',
    })
  }

  if (on) {
    delete held.deslop
  } else {
    held.deslop = false
  }
}

export function switchInSettings({
  find,
  on,
  meta,
}: {
  find({ document }: { document: SettingsDocument }): { deslop?: boolean } | undefined
  on: boolean
  meta: Meta
}): void {
  updateSettingsFile({
    meta,
    update: ({ document }) => {
      setSwitch({
        held: find({ document }),
        on,
      })

      return document
    },
  })
}

export async function switchTask({
  titanId,
  task,
  choice,
  meta,
}: {
  titanId: string
  task: string
  choice: TaskChoice
  meta: Meta
}): Promise<Output> {
  return await commit({
    titanId,
    meta,
    intent: {
      type: 'task.deslop',
      card: task,
    },
    decide: ({ state }) => {
      const card = findCard({
        state,
        ref: task,
      })
      const before = card.deslop ?? null

      if (before === choice) {
        return { skipped: 'unchanged' }
      }

      return titanEvent({
        state,
        meta,
        cardId: card.id,
        change: {
          type: 'task.deslop',
          data: {
            before,
            after: choice,
          },
        },
      })
    },
  })
}
