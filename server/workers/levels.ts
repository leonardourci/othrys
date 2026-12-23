import { TitanError } from '#store/errors.ts'
import type { Candidate, Level, TitanDispatch } from './dispatch-config.ts'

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

export const isLevel = ({ name }: { name: unknown }): boolean =>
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

  return name as LevelName
}

export const emptyLevelHelp = ({ level }: { level: LevelName }) => `Add a model to dispatch.levels.${level}.models in settings.json, or name --harness, --account or --model`

// The models a level or the routine helper tries, in order, each with the one effort they share; a model's own effort in an older file is ignored, and a rule may later reorder them here.
export function orderedModels({ list }: { list?: Pick<Level, 'effort' | 'models'> }): Candidate[] {
  return list?.models.map(model => ({
    ...model,
    effort: list.effort,
  })) ?? []
}

export const levelModels = ({
  dispatch,
  level,
}: {
  dispatch: Pick<TitanDispatch, 'levels'>
  level: LevelName
}): Candidate[] => orderedModels({ list: dispatch.levels?.[level] })
