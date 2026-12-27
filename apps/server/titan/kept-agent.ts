import { effectiveDispatch } from '#accounts/dispatch-config.ts'
import { background } from '#app/background.ts'
import type { SettingsChange } from '#settings/file.ts'
import { applyDecision } from '#store/decision.ts'
import { titanIds } from '#store/home-migration.ts'
import { withWriter, type Writer } from '#store/writer.ts'
import { agentLastUsed } from './agent-choice.ts'
import { titanConfig } from './config.ts'
import { TITAN_CARD } from './identity.ts'
import { titanEvent } from './titan.ts'

// The first rules a home saves are for new work: a Titan that has worked keeps the agent and account it runs on.
export function keepAgentsAtWork({
  before,
  after,
  actor,
  at,
}: SettingsChange): void {
  const savesFirstRules = !before.dispatch && after.dispatch !== undefined

  if (!savesFirstRules || after.dispatch?.rules?.titan) {
    return
  }

  background({
    name: 'keep agents at work',
    run: () => Promise.all(titanIds().map(titanId => withWriter({
      titanId,
      fn: ({ writer }) => keepAgent({
        writer,
        titanId,
        meta: {
          actor,
          at,
        },
      }),
    }))),
  })
}

function keepAgent({
  writer,
  titanId,
  meta,
}: {
  writer: Writer
  titanId: string
  meta: Pick<SettingsChange, 'actor' | 'at'>
}): void {
  const { state } = writer
  const config = titanConfig({
    state,
    id: titanId,
  })
  const used = agentLastUsed({ state })

  if (!used || config.titan.agent) {
    return
  }

  const agent = { ...used }

  if (agent.account && !effectiveDispatch().accounts[agent.account]) {
    delete agent.account
  }

  applyDecision({
    writer,
    decision: titanEvent({
      state,
      cardId: TITAN_CARD,
      meta,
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
    }),
  })
}
