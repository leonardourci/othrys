import { titanConfig } from '#titan/config.ts'
import { loadTitan } from '#store/store.ts'
import { polisFor, requireInPolis } from '#poleis/poleis.service.ts'
import { requireAccount, titanDispatch } from '#accounts/titan-dispatch.ts'
import { withAccount } from '#titan/agent-choice.ts'
import { titanEvent } from '#titan/titan.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { TitanError } from '#store/errors.ts'
import { candidates } from '#accounts/dispatch-config.ts'
import { withWriter } from '#store/writer.ts'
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

  const chosen = candidates({ value: [JSON.parse(args[0]!)] })[0]!

  const current = loadTitan({ titanId }).state
  const limit = polisFor({ titanId })

  if (chosen.account) {
    requireInPolis({
      limit,
      account: chosen.account,
    })
  }

  const account = requireAccount({
    effective: titanDispatch({ state: current }),
    harness: chosen.harness,
    prefer: chosen.account,
  }).name

  const {
    stateSeq,
  } = await withWriter({
    titanId,
    fn: ({ writer }) => {
      const config = titanConfig({
        state: writer.state,
        id: titanId,
      })

      const before = config.titan.agent ?? writer.state.titanAgent
      let agent = chosen

      if (before?.harness === chosen.harness
        && (before.account ?? withAccount({
          agent: before,
          state: writer.state,
        }).account) !== account) {
        agent = {
          ...before,
          ...chosen,
        }

        if (chosen.account === undefined) {
          delete agent.account
        }
      }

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
