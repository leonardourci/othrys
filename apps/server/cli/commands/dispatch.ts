import { isDeepStrictEqual } from 'node:util'
import { loadTitan } from '#store/store.ts'
import { polisFor, type PolisLimit } from '#poleis/poleis.service.ts'
import { projectRepo } from '#projects/read.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { effectiveDispatch, type Candidate } from '#accounts/dispatch-config.ts'
import { dispatchRecord, dispatchTask, levelCandidates, levelEffort, overrideOf, type DispatchChoice, type Override } from '#accounts/dispatch.ts'
import { LEVEL_DESCRIPTIONS, LEVELS, levelSetting, type LevelName } from '#accounts/levels.ts'
import { modelEfforts } from '#accounts/model-catalog.ts'
import { HARNESSES, knownHarness } from '#agents/providers.ts'
import { defineCommand, UsageError } from '#cli/define-command.ts'

const EXAMPLE = 'othrys dispatch --level medium'
const PREFER_EXAMPLE = '{"harness":"codex","model":"gpt-6.1-sol","effort":"high"}'
const PREFER_FIX = `give an object with harness and optionally account, model, effort and fast, such as ${PREFER_EXAMPLE}`

function preferOf({ prefer }: { prefer?: string }): {
  harness?: string
  override?: Override
} {
  if (prefer === undefined) {
    return {}
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(prefer)
  } catch {
    throw new UsageError({
      message: '--prefer is not valid JSON',
      fix: `give an object such as ${PREFER_EXAMPLE}`,
    })
  }

  const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
  const given: Record<string, unknown> = isObject ? parsed as Record<string, unknown> : {}
  const {
    harness,
    ...rest
  } = given

  if (typeof harness !== 'string') {
    throw new UsageError({
      message: '--prefer needs a harness',
      fix: PREFER_FIX,
    })
  }

  if (!knownHarness({ name: harness })) {
    throw new UsageError({
      message: `--prefer harness ${harness} is not one of ${HARNESSES.join(', ')}`,
      fix: PREFER_FIX,
    })
  }

  let override: Override | undefined

  try {
    override = overrideOf({ value: rest })
  } catch (error) {
    if (error instanceof TitanError && error.code === 'VALIDATION_ERROR') {
      throw new UsageError({
        message: `--prefer: ${error.message}`,
        fix: PREFER_FIX,
      })
    }

    throw error
  }

  return {
    harness,
    override,
  }
}

function startFlag({
  name,
  value,
}: {
  name: string
  value: unknown
}): string {
  if (typeof value === 'boolean') {
    return `--${name} ${value ? 'on' : 'off'}`
  }

  return `--${name} ${String(value)}`
}

function modelLine({
  index,
  model,
  note,
}: {
  index: number
  model: Candidate
  note?: string
}): string {
  const name = `${model.harness}/${model.model ?? 'harness default model'}`
  const account = model.account ?? 'the polis\'s account with the most quota'
  const efforts = modelEfforts({
    harness: model.harness,
    model: model.model,
  })

  return `${index + 1}. ${name} on ${account}; takes ${efforts.join(', ') || 'no effort'}${note ? `; ${note}` : ''}`
}

const polisLines = ({ limit }: { limit: PolisLimit }) => ({
  polis: `${limit.polis}, ${limit.folder ? `the polis of ${limit.folder}` : 'this Titan\'s own'}`,
  accounts: limit.accounts?.join(', ') ?? 'every registered account',
})

async function previewOf({
  level,
  limit,
}: {
  level: LevelName
  limit: PolisLimit
}): Promise<DispatchChoice | string> {
  try {
    return await dispatchTask({
      level,
      limit,
    })
  } catch (error) {
    if (error instanceof TitanError) {
      return error.message
    }

    throw error
  }
}

async function levelRow({
  level,
  limit,
}: {
  level: LevelName
  limit: PolisLimit
}): Promise<Record<string, unknown>> {
  const { dispatch } = effectiveDispatch()
  const description = LEVEL_DESCRIPTIONS[level]
  const models = levelCandidates({
    dispatch,
    level,
  })
  const setting = levelSetting({
    dispatch,
    level,
  })
  const source = setting.defaults ? { 'models from': 'Othrys defaults' } : {}

  const preview = await previewOf({
    level,
    limit,
  })
  const lines = models.map((
    model,
    index,
  ) => modelLine({
    index,
    model,
    note: levelEffort({
      dispatch,
      level,
      candidate: model,
    }).note,
  }))
  const { effort } = setting
  const efforts = models.map(model => model.effort ?? null)

  if (typeof preview === 'string') {
    return {
      description,
      effort,
      ...source,
      models: lines,
      efforts,
      starts: `nothing: ${preview}`,
    }
  }

  const chosen = models.findIndex(model => isDeepStrictEqual(
    model,
    preview.candidate,
  ))
  const record = dispatchRecord({ choice: preview })

  return {
    description,
    effort,
    ...source,
    models: lines,
    efforts,
    starts: `${chosen + 1}. ${record.model ?? 'harness default model'} on ${record.account}, effort ${record.effort ?? 'harness default'}`,
    why: preview.reason,
    ...record.skipped.length ? { skipped: record.skipped.map(item => `${item.who}: ${item.reason}`) } : {},
    ...record.warnings?.length ? { warnings: record.warnings } : {},
  }
}

export const dispatchCommand = defineCommand({
  name: 'dispatch',
  summary: 'Lists each level and the agent a task would start on now, without starting anything.',
  example: EXAMPLE,
  flags: {
    level: {
      type: 'choice',
      values: LEVELS,
      description: 'Show one level\'s pick and why. Without it, every level is listed with its models, their efforts and which one starts now.',
    },
    ask: {
      type: 'string',
      placeholder: '<owner words>',
      description: 'The owner\'s exact words, quoted on the receipt. Optional.',
    },
    prefer: {
      type: 'string',
      placeholder: '<json>',
      description: `Use this agent instead of the level's pick, for example ${PREFER_EXAMPLE}. It skips the quota check.`,
    },
    project: {
      type: 'string',
      placeholder: '<name>',
      description: 'The project whose polis applies. Without it, this Titan\'s own polis does.',
    },
  },
  check: ({ input }) => {
    preferOf({ prefer: input.prefer })
  },
  run: async ({
    input,
    titanId,
  }) => {
    const prefer = preferOf({ prefer: input.prefer })
    const columns = Object.keys(readSettingsFile().document.projects)

    if (input.project !== undefined && !columns.includes(input.project)) {
      throw new UsageError({
        message: `no project named ${input.project}`,
        fix: `use --project with ${columns.join(', ') || 'a project name once one exists'}, or leave it out for this Titan's own polis`,
      })
    }

    const limit = polisFor({
      titanId,
      folders: input.project === undefined ? [] : [
        projectRepo({
          state: loadTitan({ titanId }).state,
          name: input.project,
        }),
      ],
    })

    if (input.level === undefined && prefer.harness === undefined) {
      const rows = await Promise.all(LEVELS.map(level => levelRow({
        level,
        limit,
      })))

      return {
        titan: titanId,
        ...polisLines({ limit }),
        levels: Object.fromEntries(LEVELS.map((
          level,
          index,
        ) => [
          level,
          rows[index],
        ])),
      }
    }

    const choice = await dispatchTask({
      level: input.level,
      ask: input.ask,
      limit,
      harness: prefer.harness,
      override: prefer.override,
    })
    const record = dispatchRecord({ choice })

    return {
      dispatch: `${input.level ?? 'preferred agent'} for Titan ${titanId}`,
      ...polisLines({ limit }),
      pick: `${record.account} ${record.model ?? 'harness default model'} effort ${record.effort ?? 'harness default'}`,
      why: choice.reason,
      skipped: record.skipped.map(item => `${item.who}: ${item.reason}`),
      ...record.warnings?.length ? { warnings: record.warnings } : {},
    }
  },
  hints: ({ input }) => {
    const project = input.project === undefined ? '' : ` --project ${input.project}`
    const prefer = preferOf({ prefer: input.prefer })

    if (input.level === undefined && prefer.harness === undefined) {
      return [
        'Run `othrys dispatch --level <level>` for one level\'s pick and why',
        'Run `othrys task create --title <title> --brief <instructions> --level <level>` to start a task',
        'Change a level\'s models or effort in dispatch.levels in settings.json',
      ]
    }

    const chosen = prefer.harness === undefined ? `--level ${input.level}` : [
      `--harness ${prefer.harness}`,
      ...Object.entries(prefer.override ?? {}).map(([
        name,
        value,
      ]) => startFlag({
        name,
        value,
      })),
    ].join(' ')

    return [
      `Run \`othrys task create --title <title> --brief <instructions>${project} ${chosen}\` to start on this pick`,
      'Run `othrys dispatch` to compare every level',
    ]
  },
})
