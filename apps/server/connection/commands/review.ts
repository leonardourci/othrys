import { reviewDetails } from '#deslop/review-details.ts'
import { TitanError } from '#store/errors.ts'
import type { CommandRequest } from './dispatch.ts'

export async function reviewCommand({
  ws,
  id,
  args,
  send,
}: Omit<CommandRequest, 'fail'>) {
  const [
    task,
    run,
  ] = args

  if (!task || !run || args.length !== 2) {
    throw new TitanError({
      message: 'review expects <task> <run>',
      code: 'VALIDATION_ERROR',
    })
  }

  send({
    ws,
    message: {
      type: 'receipt',
      id,
      review: await reviewDetails({
        task,
        run,
      }),
    },
  })
}
