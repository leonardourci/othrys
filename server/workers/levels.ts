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
  premium: 'Only when you ask for it. The strongest models, for work where a mistake costs the most.',
}

// What a level runs when settings.json gives it no models. Claude's aliases follow its newest models; Codex names are pinned here.
export const LEVEL_DEFAULTS: Record<LevelName, Level> = {
  simple: {
    effort: 'low',
    models: [
      {
        harness: 'codex',
        model: 'gpt-6-luna',
      },
      {
        harness: 'claude',
        model: 'haiku',
      },
    ],
  },
  medium: {
    effort: 'high',
    models: [
      {
        harness: 'claude',
        model: 'opus',
      },
      {
        harness: 'codex',
        model: 'gpt-6.1-sol',
      },
    ],
  },
  hard: {
    effort: 'xhigh',
    models: [
      {
        harness: 'claude',
        model: 'opus',
      },
      {
        harness: 'codex',
        model: 'gpt-6.1-sol',
      },
    ],
  },
  premium: {
    effort: 'xhigh',
    models: [
      {
        harness: 'claude',
        model: 'fable',
      },
      {
        harness: 'codex',
        model: 'gpt-6.3-astra',
      },
    ],
  },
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

// The level as it runs: its settings when they list models, else the Othrys defaults.
export function levelSetting({
  dispatch,
  level,
}: {
  dispatch: Pick<TitanDispatch, 'levels'>
  level: LevelName
}): Level & { defaults: boolean } {
  const found = dispatch.levels?.[level]

  return found?.models?.length ? {
    ...found,
    defaults: false,
  } : {
    ...LEVEL_DEFAULTS[level],
    defaults: true,
  }
}

export function levelModels({
  dispatch,
  level,
}: {
  dispatch: Pick<TitanDispatch, 'levels'>
  level: LevelName
}): Candidate[] {
  const found = levelSetting({
    dispatch,
    level,
  })

  return found.models.map(model => ({
    ...model,
    effort: found.effort,
  }))
}
