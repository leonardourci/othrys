import { TitanError } from '#store/errors.ts'
import type { Candidate, TitanDispatch } from './dispatch-config.ts'

// The four levels a task names, fixed in Othrys; settings.json gives each only its models and effort.
export const LEVELS = [
  'simple',
  'medium',
  'hard',
  'premium',
] as const

export type LevelName = (typeof LEVELS)[number]

export const LEVEL_DESCRIPTIONS: Record<LevelName, string> = {
  simple: 'Trivial mechanical edit with an obvious path: rename, typo, formatting sweep, version bump, file gathering.',
  medium: 'Large or risky but well-defined implementation: multi-file features, refactors, migrations where the path is clear.',
  hard: 'Ambiguous or open-ended work: unclear requirements, design, investigation, root-cause analysis, with or without code.',
  premium: 'The hardest or highest-stakes work, where the owner wants the strongest model.',
}

export const LEVELS_COMMAND = 'Run `othrys dispatch` to see each level and its models'

export const isLevel = ({ name }: { name: unknown }): name is LevelName =>
  LEVELS.some(level => level === name)

export const unknownLevelProblem = ({ name }: { name: string }) => `level ${name} is not one of ${LEVELS.join(', ')}`

export function requireLevel({ name }: { name: string }): LevelName {
  if (!isLevel({ name })) {
    throw new TitanError({
      message: unknownLevelProblem({ name }),
      code: 'VALIDATION_ERROR',
      help: [LEVELS_COMMAND],
    })
  }

  return name
}

export const emptyLevelHelp = ({ level }: { level: LevelName }) => `Add a model to dispatch.levels.${level}.models in settings.json, or name --harness, --account or --model`

// The models a task of this level tries, in order, each with the level effort unless it sets its own; a rule may later reorder them here.
export function levelModels({
  dispatch,
  level,
}: {
  dispatch: Pick<TitanDispatch, 'levels'>
  level: LevelName
}): Candidate[] {
  const found = dispatch.levels?.[level]

  return found?.models.map(model => ({
    ...model,
    effort: model.effort ?? found.effort,
  })) ?? []
}
