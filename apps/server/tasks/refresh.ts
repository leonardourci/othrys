import type { TitanState } from '#store/model.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { assignDefined, sessionAttention } from '#workers/session-attachments.ts'

export function refreshTasks({
  state,
}: {
  state: TitanState
  ids?: (string | null | undefined)[]
}): void {
  const titan = state.cards[TITAN_CARD]
  const ref = state.config?.titan.session
  const session = ref ? state.sessions?.[ref] : undefined

  if (titan) {
    if (session && titan.launch?.via === 'command' && session.launch?.via === 'hooks') {
      session.launch = {
        ...titan.launch,
        harness: session.agent.provider,
      }
    }

    titan.sessionIds = session ? [session.id] : []
    assignDefined({
      target: titan,
      values: {
        agent: session && { ...session.agent },
        terminal: session?.terminal && { ...session.terminal },
        ...(session ? { settings: session.settings && { ...session.settings } } : {}),
        activity: session?.activity,
        sessionActivity: session?.sessionActivity ?? session?.activity,
        workingSince: session?.workingSince,
        turnStartedAt: session?.turnStartedAt,
        turnEndedSeq: session?.turnEndedSeq,
        turnEndedAt: session?.turnEndedAt,
      },
    })
    titan.attention = session?.agent.host === 'othrys'
      ? [
        ...titan.attention.filter(a => !a.key.startsWith('hook:')),
        ...sessionAttention({
          state,
          session,
        }),
      ]
      : session ? sessionAttention({
        state,
        session,
      }) : []
    titan.hidden = true
  }
}
