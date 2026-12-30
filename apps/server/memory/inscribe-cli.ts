import { lastDigest } from '#titan/digest-context.ts'
import { suppliedMemory } from '#titan/digest.ts'
import { recordContext } from '#titan/file-context.ts'
import { readChanges } from '#store/event-log.ts'
import { randomUUID } from 'node:crypto'
import { meta, commit, integer, type Output } from '#cli/cli-support.ts'
import { loadTitan } from '#store/store.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { inscribeOperation } from '#chat/history.ts'
import { operationEvent } from '#titan/operations.ts'
import type { ArchivedNote } from './archive.ts'
import { curateMemory } from './curate.ts'
import { homePath, memoryUse } from './limits.ts'
import { automaticInscribeParent } from './automatic-inscribe.ts'
import { heldInscribeCompact } from './inscribe-compact.ts'
import { automaticInscribeInput } from './names.ts'

export async function titanInscribe({
  values,
  positionals,
  titanId,
}: {
  values: Record<string, string | boolean | undefined>
  positionals: string[]
  titanId: string
}): Promise<Output> {
  const action = positionals[1]
  const state = loadTitan({ titanId }).state
  const m = meta({ values })
  const savedSeq = m.id ? state.eventIds[m.id] : undefined
  const saved = m.id === undefined || savedSeq === undefined ? undefined : readChanges({
    titanId,
    ids: [m.id],
  })[0]
  const savedOperation = saved?.type === 'titan.operation' && saved.data.kind === 'inscribe' ? saved.data.id : undefined
  // KEEP: /inscribe-compact compacts only after a pass that started after its request, so its start never adopts an older automatic pass.
  const startsForOwner = action === 'start' && heldInscribeCompact({ state }) !== undefined
  const running = state.historyMilestones?.findLast(item => item.kind === 'inscribe' && item.state === 'started'
    && !(startsForOwner && automaticInscribeInput({ id: item.id })))
  const requestedId = values.key === undefined ? running?.id ?? randomUUID() : String(values.key)
  const operationId = savedOperation ?? requestedId
  const through = integer({
    value: values.through,
    flag: '--through',
  })
  const error = values.error as string | undefined

  const operationState = action === 'finish' ? 'finished' : action === 'fail' ? 'failed' : 'started'
  const eventMeta = {
    ...m,
    id: m.id ?? `operation:${operationId}:${operationState}`,
  }
  const supplied = action === 'finish' ? suppliedMemory({
    titanId,
    previousDigest: (await lastDigest({ agent: state.cards[TITAN_CARD]?.agent })).digest,
  }) : []
  let archived: ArchivedNote[] = []
  const result = await commit({
    titanId,
    meta: eventMeta,
    intent: {
      type: 'titan.operation',
      card: TITAN_CARD,
    },
    decide: ({ state }) => {
      const operation = inscribeOperation({
        state,
        id: operationId,
        action,
        through,
        error,
      })
      operation.parent = automaticInscribeParent({
        state,
        id: operationId,
      }) ?? operation.parent

      const open = state.historyMilestones?.find(item => item.id === operationId && item.state === 'started')

      if (operation.state === 'finished' && open) {
        archived = curateMemory({
          titanId,
          state,
          supplied,
          startedAt: open.receipts?.[0]?.at ?? eventMeta.at,
        })
      }

      return operationEvent({
        state,
        meta: eventMeta,
        eventId: eventMeta.id,
        operation,
      })
    },
  })
  const updated = loadTitan({ titanId }).state
  const operation = updated.historyMilestones?.find(item => item.id === operationId)

  if (!operation) {
    throw new Error('Inscribe milestone was not recorded')
  }

  const previousPass = updated.historyMilestones?.find(item => item.id === operation.historySince
    && item.id !== operation.id && item.kind === 'inscribe' && item.state === 'finished'
    && item.through <= operation.through)

  const receipt = {
    ...result,
    milestone: operationId,
    historySince: operation.historySince,
    after: operation.after ?? previousPass?.through ?? 0,
    through: operation.through,
    records: recordContext({ titanId }),
  }

  if (action === 'fail') {
    return receipt
  }

  return {
    ...receipt,
    memory: memoryUse({
      titanId,
      state: updated,
    }),
    ...archived.length ? {
      archived: archived.map(({
        file,
        text,
        why,
      }) => ({
        file: homePath({ file }),
        note: text,
        why,
      })),
    } : {},
  }
}
