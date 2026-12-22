import type { TitanState } from '#core/model.ts'
import type { Card } from '#tasks/model.ts'
import { TitanError } from '#store/errors.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Pause } from './model.ts'

export function runBlocker({
  state,
  card,
}: {
  state: Pick<TitanState, 'pause' | 'projectPauses'>
  card?: Pick<Card, 'id' | 'project' | 'pause'>
}): Pause | undefined {
  const projectPause = card?.project ? state.projectPauses?.[card.project] : undefined

  return state.pause ?? projectPause ?? card?.pause
}

export function mayRun({ ...input }: Parameters<typeof runBlocker>[0]): boolean {
  return runBlocker(input) === undefined
}

export function requireMayRun({ ...input }: Parameters<typeof runBlocker>[0]): void {
  const pause = runBlocker(input)

  if (pause) {
    const scope = input.card?.id ?? TITAN_CARD
    throw new TitanError({
      code: 'PAUSED',
      message: `Work is paused: ${pause.reason}`,
      help: [`Resume ${scope} or send a message; a project or Titan pause must also be resumed`],
    })
  }
}
