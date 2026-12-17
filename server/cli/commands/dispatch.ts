import { loadTitan } from '#core/store.ts'
import { projectRepo } from '#projects/read.ts'
import { readSettingsFile } from '#settings/file.ts'
import { TitanError } from '#store/errors.ts'
import { LEVELS } from '#workers/dispatch-check.ts'
import { dispatchRecord, dispatchTask, overrideOf, type Override } from '#workers/dispatch.ts'
import { HARNESSES, knownHarness } from '#workers/providers.ts'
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

export const dispatchCommand = defineCommand({
  name: 'dispatch',
  summary: 'Shows which agent a task would start on at a level, without starting anything.',
  example: EXAMPLE,
  flags: {
    level: {
      type: 'choice',
      values: LEVELS,
      required: true,
      description: 'The dispatch level. Othrys takes the first usable model of the level for this Titan.',
    },
    ask: {
      type: 'string',
      placeholder: '<owner words>',
      description: 'The owner\'s exact words. Premium and --prefer need them.',
    },
    prefer: {
      type: 'string',
      placeholder: '<json>',
      description: `Use this agent instead of the level's pick, for example ${PREFER_EXAMPLE}. It skips the quota check and needs --ask.`,
    },
    project: {
      type: 'string',
      placeholder: '<name>',
      description: 'The project whose account order applies.',
    },
  },
  check: ({ input }) => {
    preferOf({ prefer: input.prefer })
    const hasOwnerWords = Boolean(input.ask?.trim())

    if (input.prefer !== undefined && !hasOwnerWords) {
      throw new UsageError({
        message: '--prefer needs --ask',
        fix: 'add --ask "<the owner\'s exact words>"; the quote confirms the owner asked for this agent',
      })
    }

    if (input.level === 'premium' && !hasOwnerWords) {
      throw new UsageError({
        message: 'premium needs --ask',
        fix: 'add --ask "<the owner\'s exact words>"; premium is only for what the owner asked for',
      })
    }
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
        fix: `use --project with ${columns.join(', ') || 'a project name once one exists'}, or leave it out for the global account order`,
      })
    }

    const choice = await dispatchTask({
      level: input.level,
      ask: input.ask,
      titanId,
      project: input.project === undefined ? undefined : projectRepo({
        state: loadTitan({ titanId }).state,
        name: input.project,
      }),
      harness: prefer.harness,
      override: prefer.override,
    })
    const record = dispatchRecord({ choice })

    return {
      dispatch: `${input.level} for Titan ${titanId}`,
      pick: `${record.account} ${record.model ?? 'harness default model'} effort ${record.effort ?? 'harness default'}`,
      why: choice.reason,
      skipped: record.skipped.map(item => `${item.who}: ${item.reason}`),
    }
  },
  hints: ({ input }) => {
    const project = input.project === undefined ? '' : ` --project ${input.project}`
    const ownerWords = input.level === 'premium' ? ' --ask "<the owner\'s exact words>"' : ''
    const prefer = preferOf({ prefer: input.prefer })
    const chosen = prefer.harness === undefined ? `--level ${input.level}${ownerWords}` : [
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
      `Run \`othrys dispatch --level ${input.level === 'hard' ? 'medium' : 'hard'}${project}\` to compare another level`,
    ]
  },
})
