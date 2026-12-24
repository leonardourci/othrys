import { isDeepStrictEqual } from 'node:util'
import type { TitanState, Decision } from '#core/model.ts'
import { base, type Meta } from '#core/command-meta.ts'
import { TitanError } from '#store/errors.ts'
import { savedView } from './view.ts'

export function decideView({
  state,
  patch,
  meta,
}: {
  state: TitanState
  patch: unknown
  meta: Meta
}): Decision {
  if (meta.id && Object.hasOwn(
    state.eventIds,
    meta.id,
  )) {
    return { skipped: 'duplicate' }
  }

  if (meta.ifRevision !== undefined && meta.ifRevision !== (state.viewRevision ?? 0)) {
    throw new TitanError({
      message: 'view preferences changed; reload and retry',
      code: 'REVISION_CONFLICT',
    })
  }

  const before = savedView({
    state,
    input: {},
  })
  const after = savedView({
    state,
    input: patch,
  })

  if (isDeepStrictEqual(
    before,
    after,
  )) {
    return { skipped: 'unchanged' }
  }

  return {
    event: {
      ...base({
        state,
        meta,
        cardId: '$all',
      }),
      type: 'titan.view',
      data: {
        before,
        after,
      },
    },
  }
}
