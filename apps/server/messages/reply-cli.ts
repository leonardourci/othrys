import { TitanError } from '#store/errors.ts'
import { readInput } from '#core/request-context.ts'
import { loadTitan } from '#core/store.ts'
import { COMMON, guard, meta, parse, required, type Options, type Output } from '#core/cli-support.ts'
import { sendReply } from './reply.ts'

export const reply = guard({
  handler: async ({ args }) => {
    const options: Options = {
      ...COMMON,
      actor: { type: 'string' },
      text: { type: 'string' },
      file: { type: 'string' },
      'idempotency-key': { type: 'string' },
      'task-message': { type: 'boolean' },
    }
    const {
      values,
      positionals,
      titanId,
    } = parse({
      args,
      options,
      positionals: 1,
    })
    const ref = required({
      value: positionals[0],
      what: 'card id',
    })

    const file = values.file as string | undefined

    if ((values.text === undefined) === (file === undefined)) {
      throw new TitanError({
        message: 'give either --text or --file',
        code: 'VALIDATION_ERROR',
      })
    }

    let text = values.text as string | undefined

    if (file !== undefined) {
      try {
        text = readInput({ file: file })
      } catch (error) {
        throw new TitanError({
          message: `cannot read reply text from ${file}: ${(error as Error).message}`,
          code: 'VALIDATION_ERROR',
        })
      }
    }

    const send = values['task-message'] ? (await import('./task-message.ts')).sendTaskMessage : sendReply
    const receipt = await send({
      titanId,
      request: {
        card: ref,
        text: text!,
        actor: meta({ values }).actor,
        reason: meta({ values }).reason,
        ...(values['idempotency-key'] ? { id: values['idempotency-key'] as string } : {}),
      },
    })
    const out: Output = { reply: receipt }
    const current = loadTitan({ titanId }).state.cards[receipt.card]

    if ('recordError' in receipt && receipt.recordError && receipt.state === 'failed') {
      out.help = ['The send failed and nothing was delivered; once the cause is fixed, send again without --idempotency-key']
    } else if ('recordError' in receipt && receipt.recordError) {
      out.help = [`The send ended ${receipt.state} but was not recorded, so the Titan still shows it queued; check the task's inbox or the session before sending again`]
    } else if (current?.steering
      ?.some(message => message.reply === receipt.reply)
      && receipt.state !== 'delivered') {
      out.help = [`Instruction ${receipt.reply} is saved in the task inbox until the worker acknowledges it. Pending IDs replay when the worker opens or resumes; held workers wait for release. Retry with the same key to preserve its identity.`]
    } else if (receipt.state === 'failed') {
      out.help = [`Fix the cause, then retry with --idempotency-key ${receipt.reply}`]
    } else if (receipt.state === 'delivery_unknown') {
      out.help = ['The message may have landed; a retry with the same key does not resend. When its session has a transcript, Othrys checks it once the session is idle and resends a missing message up to twice itself']
    } else if (receipt.state === 'queued') {
      out.help = [`Read tasks/${receipt.card}/task.log in Titan ${titanId} or inspect the session before sending again. A retry with the same key does not resend.`]
    } else {
      out.help = [`Read tasks/${receipt.card}/task.log in Titan ${titanId} for its receipts`]
    }

    return out
  },
})
