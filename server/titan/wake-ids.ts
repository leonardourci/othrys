import type { TitanState } from '#core/model.ts'

// Each wake ID starts one turn. Retrying a failed wake adds or increments its attempt suffix.
export const wakeId = ({
  through,
  state,
}: {
  through: number
  state: TitanState
}) => {
  let attempt = 1

  for (const session of Object.values(state.sessions ?? {})) {
    const started = WAKE_TURN.exec(session.wakeStarted ?? '')

    if (started && Number(started[1]) === through) {
      attempt = Math.max(
        attempt,
        Number(started[2] ?? 1) + 1,
      )
    }
  }

  let id = attempt === 1 ? `wake:${through}` : `wake:${through}.${attempt}`

  while (Object.hasOwn(
    state.eventIds,
    `${id}:hosted`,
  )) {
    attempt += 1
    id = `wake:${through}.${attempt}`
  }

  return id
}

export const WAKE_ID = /^wake:(\d+)(?:\.\d+)?$/

export const WAKE_TURN = /^wake:(\d+)(?:\.(\d+))?:hosted$/

export const WAKE_HANDLED = /^wake:(\d+):handled$/

// The highest change a wake id matching pattern covers, or 0.
export function wakesThrough({
  state,
  pattern,
}: {
  state: TitanState
  pattern: RegExp
}): number {
  const observed = Object.values(state.sessions ?? {}).flatMap(session => [
    session.wakeStarted ?? '',
    session.wakeHandled ?? '',
  ])
  const covered = [
    ...Object.keys(state.eventIds),
    ...observed,
  ].flatMap(id => pattern.exec(id)?.[1] ?? [])
    .map(Number)

  return Math.max(
    0,
    ...covered,
  )
}

export function handledWakesThrough({ state }: { state: TitanState }): number {
  return Math.max(
    wakesThrough({
      state,
      pattern: WAKE_HANDLED,
    }),
    state.titanHandledSeq ?? 0,
  )
}
