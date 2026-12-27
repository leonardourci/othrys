import { TitanError } from '#store/errors.ts'
import { agentTrouble } from '#agents/agent-trouble.ts'
import { knownHarness, PROVIDERS } from '#agents/providers.ts'
import type { createHost } from '#workers/hosting/host.ts'
import type { CommandRequest } from './dispatch.ts'

export function modelsCommand({
  ws,
  id,
  args,
  fail,
  send,
  agents,
}: CommandRequest & {
  agents: ReturnType<typeof createHost>
}) {
  const refresh = args.at(-1) === '--refresh'
  const positional = refresh ? args.slice(
    0,
    -1,
  ) : args
  const harness = knownHarness({ name: positional[0] })

  if (positional.length < 1 || positional.length > 2 || !harness) {
    throw new TitanError({
      message: 'models expects claude, codex or pi, an optional account name and an optional --refresh',
      code: 'VALIDATION_ERROR',
    })
  }

  void agents.models({
    harness,
    account: positional[1],
    refresh,
  })
    .then(models => send({
      ws,
      message: {
        type: 'receipt',
        id,
        models,
      },
    }))
    .catch((error: Error) => {
      const trouble = agentTrouble({
        harness,
        error: error.message,
      })
      const advice = trouble ? `${trouble.advice}, then reload.`
        : `The models of ${PROVIDERS[harness].name} could not be read. Reload to try again.`
      fail({
        error: error instanceof TitanError ? error.message : advice,
        code: error instanceof TitanError ? error.code : 'CATALOG_UNAVAILABLE',
      })
    })
}
