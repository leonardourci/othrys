import { COMMON, meta, parse, type Output } from '#core/cli-support.ts'
import { ownerActor, TITAN_ACTOR } from '#core/actors.ts'
import { applyDecision } from '#core/decision.ts'
import type { TitanState } from '#core/model.ts'
import { withWriter } from '#core/writer.ts'
import { TitanError } from '#store/errors.ts'
import { isUpdate } from './context-notes.ts'
import { TITAN_CARD } from './identity.ts'
import { titanEvent } from './titan.ts'

const MAX_IDS = 100

// An ID with no pending update was processed or settled before; a helper outcome's ID extends its batch's record ID.
function recorded({
  state,
  id,
}: {
  state: TitanState
  id: string
}): boolean {
  const batchRecord = /^(helper-finished:[^:]+):/.exec(id)?.[1] ?? id

  return Object.hasOwn(
    state.eventIds,
    id,
  ) || Object.hasOwn(
    state.eventIds,
    batchRecord,
  )
}

function pendingIds({
  state,
  ids,
}: {
  state: TitanState
  ids: string[]
}): string[] {
  return ids.filter(id => {
    const note = state.contextNotes?.find(note => note.id === id && isUpdate({ note }))

    if (note && !note.presented) {
      throw new TitanError({
        message: `no turn has listed ${id} yet, so it cannot be processed`,
        code: 'NOT_PRESENTED',
      })
    }

    if (!note && !recorded({
      state,
      id,
    })) {
      throw new TitanError({
        message: `no update ${id}`,
        code: 'NOT_FOUND',
      })
    }

    return note !== undefined
  })
}

export async function titanProcessed({ args }: { args: string[] }): Promise<Output> {
  const {
    values,
    positionals: ids,
    titanId,
  } = parse({
    args,
    options: {
      ...COMMON,
      actor: { type: 'string' },
    },
    positionals: MAX_IDS,
  })
  const m = meta({ values })

  if (m.actor !== TITAN_ACTOR && !ownerActor({ actor: m.actor })) {
    throw new TitanError({
      message: 'Only Titan or the owner marks updates processed',
      code: 'VALIDATION_ERROR',
    })
  }

  if (!ids.length) {
    throw new TitanError({
      message: 'give the record IDs to mark processed',
      code: 'VALIDATION_ERROR',
    })
  }

  return await withWriter({
    titanId,
    fn: ({ writer }) => {
      const pending = pendingIds({
        state: writer.state,
        ids,
      })

      if (pending.length) {
        applyDecision({
          writer,
          decision: titanEvent({
            state: writer.state,
            cardId: TITAN_CARD,
            meta: m,
            change: {
              type: 'titan.processed',
              data: { ids: pending },
            },
          }),
        })
      }

      return { processed: pending }
    },
  })
}
