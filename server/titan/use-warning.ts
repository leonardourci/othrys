import type { Decision, TitanState } from '#core/model.ts'
import type { Meta } from '#core/command-meta.ts'
import { readSettingsFile } from '#settings/file.ts'
import { fallbackAccount } from '#workers/dispatch-check.ts'
import type { AgentRef, AgentSession } from '#workers/model.ts'
import { harnessOf } from '#workers/providers.ts'
import { sessionId } from '#workers/session-attachments.ts'
import { decideNote } from '#tasks/notes.ts'
import { TITAN_CARD } from './identity.ts'

// A Titan's own session is never blocked by its use list; when the account or model it runs on changes to one outside the list, one note records it in titan.log.
export function decideUseWarning({
  state,
  titanId,
  agent,
  model,
  previous,
  meta,
}: {
  state: TitanState
  titanId: string
  agent: AgentRef
  model?: string
  previous?: AgentSession
  meta: Meta
}): Decision | undefined {
  const use = readSettingsFile().document.titans[titanId]?.dispatch?.use
  const provider = harnessOf({ provider: agent.provider })
  const account = agent.account ?? fallbackAccount({ provider })

  if (!use || use.includes(account) || use.includes(provider)) {
    return undefined
  }

  if (previous && previous.agent.account === agent.account && previous.settings?.model === model) {
    return undefined
  }

  const running = [
    account,
    model,
  ].filter(Boolean)
    .join(' ')

  return decideNote({
    state,
    ref: TITAN_CARD,
    note: {
      kind: 'context',
      source: 'othrys:dispatch-use',
      text: `Titan runs on ${running}, which is outside titans.${titanId}.dispatch.use`,
    },
    meta: {
      ...meta,
      id: `use-warning:${sessionId({ agent })}:${running}`,
    },
  })
}
