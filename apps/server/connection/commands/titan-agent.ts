import { chooseTitanAgent } from '#titan/agent-loan.ts'
import { TitanError } from '#store/errors.ts'
import { candidates } from '#accounts/dispatch-config.ts'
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

  const { stateSeq } = await chooseTitanAgent({
    titanId,
    chosen: candidates({ value: [JSON.parse(args[0]!)] })[0]!,
    meta: {
      id,
      at: new Date().toISOString(),
      actor: 'web',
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
