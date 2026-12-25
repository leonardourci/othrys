import { asRecord, invalid } from '#cli/command-validation.ts'
import type { ThreadBoundary } from '#chat/thread-history.ts'
import { THREAD_CURSOR, threadPath } from '#chat/transcripts-read.ts'
import { TitanError } from '#store/errors.ts'
import { findCard } from '#tasks/push-rules.ts'
import type { TitanState } from '#store/model.ts'
import type { createThreadSubscriptions } from '#connection/thread-subscriptions.ts'
import type { CommandRequest } from './dispatch.ts'
import { background } from '#app/background.ts'

type ThreadSubscriptions = ReturnType<typeof createThreadSubscriptions>

const MAX_BOUNDARY_LENGTH = 2048
const MAX_ENTRY_IDS = 50
const MAX_ENTRY_ID_LENGTH = 400

function retainedBoundary({ value }: { value?: string }): ThreadBoundary {
  if (!value || value.length > MAX_BOUNDARY_LENGTH) {
    throw invalid({ message: 'invalid retained conversation boundary' })
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(value)
  } catch {
    throw invalid({ message: 'invalid retained conversation boundary' })
  }

  const boundary = asRecord({ value: parsed })

  if (!boundary || typeof boundary.oldest !== 'string' || !boundary.oldest
    || (boundary.session !== undefined && typeof boundary.session !== 'string')) {
    throw invalid({ message: 'invalid retained conversation boundary' })
  }

  return {
    oldest: boundary.oldest,
    session: boundary.session,
  }
}

export function threadCommand({
  ws,
  id,
  args,
  fail,
  send,
  state,
  subscriptionMap,
  retainThreads,
  bindThread,
  threadPage,
  threadEntries,
}: CommandRequest & {
  state(): TitanState
  subscriptionMap: ThreadSubscriptions['subscriptionMap']
  retainThreads: ThreadSubscriptions['retainThreads']
  bindThread: ThreadSubscriptions['bindThread']
  threadPage: ThreadSubscriptions['threadPage']
  threadEntries: ThreadSubscriptions['threadEntries']
}) {
  if (!args[0]) {
    // Without a card the tab stops following its task conversations; Titan's own stays.
    retainThreads({
      ws,
      cards: [],
    })
    send({
      ws,
      message: {
        type: 'receipt',
        id,
      },
    })

    return
  }

  const card = findCard({
    state: state(),
    ref: args[0],
  })
  const map = subscriptionMap({ card: card.id })
  const old = map.get(ws)

  if (args[1] === '--entry') {
    const ids = args.slice(2)

    const badId = ids.some(entry => !entry || entry.length > MAX_ENTRY_ID_LENGTH)

    if (!ids.length || ids.length > MAX_ENTRY_IDS || badId) {
      throw invalid({ message: 'thread --entry takes 1 to 50 row ids' })
    }

    if (old?.card !== card.id) {
      throw new TitanError({
        message: 'Open this conversation before reading its rows',
        code: 'THREAD_UNAVAILABLE',
      })
    }

    background({
      name: 'tool details',
      run: async () => {
        try {
          const texts = await threadEntries({
            sub: old,
            card,
            ids,
          })
          send({
            ws,
            message: {
              type: 'receipt',
              id,
              texts,
            },
          })
        } catch (error) {
          fail({
            error: error instanceof Error ? error.message : String(error),
            code: error instanceof TitanError ? error.code : 'UNKNOWN',
          })
        }
      },
    })

    return
  }

  const restoring = args[1] === '--retain'
  const retain = restoring ? retainedBoundary({ value: args[2] }) : undefined
  const cursorGiven = args[1] !== undefined && !args[1].startsWith('--')
  const before = cursorGiven ? args[1] : undefined

  if (before !== undefined && (before.length > 200 || !THREAD_CURSOR.test(before))) {
    throw new TitanError({
      message: 'invalid thread cursor',
      code: 'VALIDATION_ERROR',
    })
  }

  const sameThread = old !== undefined && old.card === card.id
    && old.path === threadPath({ card })

  if (!sameThread) {
    bindThread({
      ws,
      card,
    })
  }

  const sub = map.get(ws)!
  background({
    name: 'conversation read',
    run: async () => {
      try {
        await threadPage({
          sub,
          card,
          before,
          retain,
          receipt: id,
        })
      } catch (error) {
        fail({
          error: error instanceof Error ? error.message : String(error),
          code: error instanceof TitanError ? error.code : 'UNKNOWN',
        })
      }
    },
  })
}
