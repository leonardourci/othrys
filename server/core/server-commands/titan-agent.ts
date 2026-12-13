import { titanConfig } from '#titan/config.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { TitanError } from '#store/errors.ts'
import { harnessAccount } from '#workers/account-choice.ts'
import { candidates, effectiveDispatch } from '#workers/dispatch-config.ts'
import { withWriter } from '#core/writer.ts'
import type { CommandRequest } from './dispatch.ts'

export async function titanAgentCommand({
  ws,
  id,
  args,
  send,
  titanId,
  kick,
}: CommandRequest & {
  titanId: string
  kick(): void
}) {
  if (args.length !== 1) {
    throw new TitanError({
      message: 'titan-agent expects one agent configuration',
      code: 'VALIDATION_ERROR',
    })
  }

  const agent = candidates({ value: [JSON.parse(args[0]!)] })[0]!

  if (agent.account) {
    // Refuses an account not registered for this harness.
    harnessAccount({
      effective: effectiveDispatch(),
      harness: agent.harness,
      prefer: agent.account,
    })
  }

  const {
    stateSeq,
  } = await withWriter({
    titanId,
    fn: ({ writer }) => {
      const config = titanConfig({
        state: writer.state,
        id: titanId,
      })

      if (Object.hasOwn(
        writer.state.eventIds,
        id,
      )) {
        return {
          stateSeq: writer.state.seq,
        }
      }

      const decision = titanEvent({
        state: writer.state,
        cardId: TITAN_CARD,
        meta: {
          id,
          at: new Date().toISOString(),
          actor: 'web',
        },
        change: {
          type: 'titan.configured',
          data: {
            ...config,
            titan: {
              ...config.titan,
              agent,
            },
          },
        },
      })

      if ('event' in decision) {
        writer.append({ event: decision.event })
      }

      return {
        stateSeq: writer.state.seq,
      }
    },
  })
  kick()

  send({
    ws,
    message: {
      type: 'receipt',
      id,
      saved: true,
      stateSeq,
    },
  })
}
