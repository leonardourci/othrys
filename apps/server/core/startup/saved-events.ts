import { join } from 'node:path'
import { log } from '#core/diagnostics.ts'
import { matches, type EventSelection } from '#core/event-index.ts'
import type { TitanEvent, TitanState } from '#core/model.ts'
import type { NativePositions } from '#core/native-positions.ts'
import { nativeEvent } from '#core/native-state.ts'
import { TitanError } from '#store/errors.ts'
import { taskFiles } from '#store/file-home.ts'
import { readLog } from '#store/log.ts'
import { othrysHome } from '#store/paths.ts'
import { knownCards } from '#tasks/select.ts'
import { TITAN_CARD } from '#titan/identity.ts'

// Task events straight from the logs of the tasks that changed in the selected time, before the home is loaded.
export function readTaskEvents({
  state,
  ids,
  selection,
}: {
  state: TitanState
  ids: NativePositions
  selection: EventSelection & { atOrAfter: string }
}): TitanEvent[] {
  const changed = Object.values(knownCards({ state }))
    .filter(card => card.id !== TITAN_CARD && (card.updatedAt ?? '') >= selection.atOrAfter)
  const events: TitanEvent[] = []

  const readTask = ({ id }: { id: string }) => {
    readLog({
      path: join(
        taskFiles({
          home: othrysHome(),
          titan: selection.titanId,
          task: id,
        }),
        'task.log',
      ),
      readOnly: true,
      accept: ({ entry }) => {
        const event = nativeEvent({
          entry,
          ids,
          scope: id,
        })

        if (event && matches({
          event,
          selection,
        })) {
          events.push(event)
        }
      },
    })
  }

  for (const { id } of changed) {
    try {
      readTask({ id })
    } catch (error) {
      if (!(error instanceof TitanError)) {
        throw error
      }

      log({
        level: 'warn',
        operation: 'startup.task-events',
        titanId: selection.titanId,
        taskId: id,
        error,
      })
    }
  }

  return events.sort((
    a,
    b,
  ) => a.seq - b.seq)
}
