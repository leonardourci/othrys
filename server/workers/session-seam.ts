export type SessionRequest = {
  kind: 'context'
  compacted?: boolean
} | { kind: 'turnEnd' }

interface Answers {
  context: string
  turnEnd: string | undefined
}

// What an agent session may ask the rest of Othrys for, as plain data. Main answers on demand from its current
// state, so the session reads none of it itself.
export interface MainAnswers {
  // A session skips the step a request serves when main does not answer that kind.
  answers({ kind }: { kind: SessionRequest['kind'] }): boolean
  ask<Kind extends SessionRequest['kind']>(request: Extract<SessionRequest, { kind: Kind }>): Promise<Answers[Kind]>
}

export function mainAnswers({
  context,
  turnEnd,
}: {
  context?({ compacted }: { compacted?: boolean }): Promise<string>
  turnEnd?(): Promise<string | undefined>
}): MainAnswers {
  return {
    answers: ({ kind }) => (kind === 'context' ? context : turnEnd) !== undefined,
    ask: (async (request: SessionRequest) => request.kind === 'context'
      ? context!({ compacted: request.compacted })
      : turnEnd!()) as MainAnswers['ask'],
  }
}
