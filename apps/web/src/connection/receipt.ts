import { CommandFailure } from '#web-shared/pending-intents.ts'
import type { Receipt } from './connection.ts'

export function receiptFailure({ receipt }: { receipt: Receipt }) {
  const reply = receipt.reply && typeof receipt.reply === 'object' ? receipt.reply : undefined
  const replyFailed = reply && 'state' in reply && reply.state === 'failed'

  if (receipt.state !== 'failed' && !replyFailed) {
    return undefined
  }

  const replyDetail = replyFailed && 'detail' in reply ? reply.detail : undefined
  const reason = typeof replyDetail === 'string' ? replyDetail : receipt.detail

  return new CommandFailure({
    message: typeof reason === 'string' ? reason : 'Turn could not start',
    code: 'START_FAILED',
  })
}
