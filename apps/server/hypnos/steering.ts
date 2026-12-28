import { ownerPolis } from '#memory/owner-polis.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { readSettingsFile } from '#settings/file.ts'
import { titanExists } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import { nightWorkspace } from './workspace.ts'
import { appendNight } from './files.ts'
import type { Night, SavedNight } from './model.ts'

export function nightNotice({ night }: { night: Night }): string {
  const change = night.endedAt
    ? `ended at ${night.endedAt}: ${night.endReason}`
    : `recorded instructions version ${night.instructionVersion}, with wake ${night.wakeAt}`

  return `Hypnos night ${night.id}, workspace ${night.workspaceId}, ${change}. This is a recorded workspace event. Follow only the current <othrys-hypnos> context for your current workspace, not a previous night's instructions. Keep ongoing work going.`
}

export function nightRecipients({ workspaceId }: { workspaceId: string }): string[] {
  const { document } = readSettingsFile()

  return Object.entries(document.titans).filter(([
    titanId,
    titan,
  ]) => {
    try {
      return nightWorkspace({ polis: titan.polis ?? DEFAULT_POLIS }).id === workspaceId
    } catch (error) {
      log({
        level: 'warn',
        operation: 'hypnos.workspace',
        titanId,
        error,
      })

      return false
    }
  })
    .map(([id]) => id)
}

export async function queueNightNotice({
  saved,
  transition,
  titanId,
  current,
}: {
  saved: SavedNight
  transition: string
  titanId: string
  current(): boolean
}): Promise<void> {
  const { document } = readSettingsFile()
  const titan = document.titans[titanId]

  if (!titan || !titanExists({ titanId })) {
    return
  }

  if (nightWorkspace({ polis: titan.polis ?? DEFAULT_POLIS }).id !== saved.night.workspaceId) {
    return
  }

  const id = `hypnos:${saved.night.id}:${transition}:${titanId}`
  const queued = await withWriter({
    titanId,
    fn: ({ writer }) => {
      if (!current()) {
        return false
      }

      if (Object.hasOwn(
        writer.state.eventIds,
        id,
      )) {
        return true
      }

      const polis = ownerPolis({ state: writer.state })

      if (nightWorkspace({ polis }).id !== saved.night.workspaceId) {
        return false
      }

      writer.append({
        event: {
          v: 1,
          id,
          seq: writer.state.seq + 1,
          at: new Date().toISOString(),
          actor: 'othrys',
          cardId: TITAN_CARD,
          type: 'titan.wakes-observed',
          data: {
            checked: [],
            items: [
              {
                card: TITAN_CARD,
                episode: id,
                reason: {
                  kind: 'instruction unread',
                  detail: nightNotice({ night: saved.night }),
                },
                checkOnce: true,
                mainOnly: true,
              },
            ],
          },
        },
      })

      return true
    },
  })

  if (!queued) {
    return
  }

  appendNight({
    saved,
    event: {
      v: 1,
      id: `notice-queued:${transition}:${titanId}`,
      type: 'notice-queued',
      at: new Date().toISOString(),
      recipients: [],
      transition,
      titanId,
    },
  })
}
