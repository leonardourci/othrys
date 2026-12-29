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
      code: 'NOT_FOUND',
      help: [
        `Use --level ${LEVELS.join(', ')}`,
        LEVELS_COMMAND,
      ],
    })
  }

  return name as LevelName
}

// A configured command is known only by its account; quota picks the account of every other model.
function withoutOwnAccount({ model }: { model: Candidate }): Candidate {
  if (model.harness === 'agent') {
    return model
  }

  const shared = { ...model }
  delete shared.account

  return shared
}

const modelKey = ({
  harness,
  model,
  account,
}: Candidate) => JSON.stringify([
  harness,
  model,
  account,
])

export const sameModel = ({
  a,
  b,
}: {
  a: Candidate
  b: Candidate
}): boolean => {
  const [
    first,
    second,
  ] = [
    a,
    b,
  ].map(model => modelKey(withoutOwnAccount({ model })))

  return first === second
}

export function listedModels({ models }: { models: Candidate[] }): Candidate[] {
  const distinct = new Map<string, Candidate>()

  for (const listed of models) {
    const model = withoutOwnAccount({ model: listed })
    const key = modelKey(model)

    if (!distinct.has(key)) {
      distinct.set(
        key,
        model,
      )
    }
  }

  return [...distinct.values()]
}

// KEEP: a name left in would make the version before refuse settings.json once its account is removed.
export const withListedModels = <List extends { models: Candidate[] }>({
  list,
}: {
  list: List
}): List => ({
  ...list,
  models: listedModels({ models: list.models }),
})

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
