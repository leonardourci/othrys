import type { TitanState } from '#core/model.ts'
import type { Card } from '#tasks/model.ts'
import { TitanError } from '#store/errors.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { Pause, PauseScope } from './model.ts'
import { projectFolderName } from '#projects/folder-name.ts'

export function projectPause({
  pauses,
  project,
}: {
  pauses: TitanState['projectPauses']
  project?: string
}): Pause | undefined {
  const key = project && projectFolderName({ name: project })

  return key && pauses && Object.hasOwn(
    pauses,
    key,
  ) ? pauses[key] : undefined
}

export function scopeIncludes({
  scope,
  card,
}: {
  scope: PauseScope
  card: Pick<Card, 'id' | 'project'>
}): boolean {
  if ('titan' in scope) {
    return true
  }

  if ('task' in scope) {
    return card.id === scope.task
  }

  return !!card.project
    && projectFolderName({ name: card.project }) === projectFolderName({ name: scope.project })
}

export function runBlocker({
  state,
  card,
}: {
  state: Pick<TitanState, 'pause' | 'projectPauses'>
  card?: Pick<Card, 'id' | 'project' | 'pause'>
}): Pause | undefined {
  return state.pause ?? projectPause({
    pauses: state.projectPauses,
    project: card?.project,
  }) ?? card?.pause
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
