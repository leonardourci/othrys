import { COMMON, parse, type Options } from '#core/cli-support.ts'
import { TitanError } from '#store/errors.ts'

interface FlagBase {
  description: string
  required?: true
}

type Flag =
  | (FlagBase & {
    type: 'string'
    // The placeholder shown for the value, for example `<owner words>`.
    value?: string
  })
  | (FlagBase & {
    type: 'choice'
    values: readonly string[]
  })
  | (FlagBase & { type: 'boolean' })

export type Flags = Record<string, Flag>

type FlagValue<F extends Flag> = F extends {
  type: 'choice'
  values: readonly (infer V)[]
} ? V
  : F extends { type: 'boolean' } ? boolean
    : string

// The declared flags become the input: a required flag is always there, a choice is the union of its values.
type Input<F extends Flags> =
  & { [K in keyof F as F[K] extends { required: true } ? K : never]: FlagValue<F[K]> }
  & { [K in keyof F as F[K] extends { required: true } ? never : K]?: FlagValue<F[K]> }

// A refused command line: what is wrong, how to fix it and a line that works.
export class UsageError extends TitanError {
  readonly fix: string
  readonly example?: string

  constructor({
    message,
    fix,
    example,
  }: {
    message: string
    fix: string
    example?: string
  }) {
    super({
      message,
      code: 'VALIDATION_ERROR',
    })
    this.fix = fix
    this.example = example
  }
}

export interface CommandDefinition<F extends Flags> {
  name: string
  summary: string
  flags: F
  example: string
  // Rules between flags; throw a UsageError naming the flag and the fix.
  check?({ input }: { input: Input<F> }): void
  run({
    input,
    titanId,
  }: {
    input: Input<F>
    titanId: string
  }): Promise<Record<string, unknown>> | Record<string, unknown>
  // Next steps for the caller, shown under `help` in the output.
  hints?({
    input,
    output,
  }: {
    input: Input<F>
    output: Record<string, unknown>
  }): string[]
}

export interface Command {
  name: string
  summary: string
  flags: Flags
  example: string
  usage: string
  help: string
  execute({ args }: { args: string[] }): Promise<Record<string, unknown>>
}

const placeholder = ({
  name,
  flag,
}: {
  name: string
  flag: Flag
}): string => {
  if (flag.type === 'choice') {
    return `<${flag.values.join('|')}>`
  }

  return flag.type === 'string' ? flag.value ?? `<${name}>` : ''
}

const flagText = ({
  name,
  flag,
}: {
  name: string
  flag: Flag
}): string => [
  `--${name}`,
  placeholder({
    name,
    flag,
  }),
].filter(Boolean)
  .join(' ')

function usageOf({ definition }: { definition: CommandDefinition<Flags> }): string {
  const flags = Object.entries(definition.flags).map(([
    name,
    flag,
  ]) => {
    const text = flagText({
      name,
      flag,
    })

    return flag.required ? text : `[${text}]`
  })

  return [
    'othrys',
    definition.name,
    ...flags,
  ].join(' ')
}

function helpOf({ definition }: { definition: CommandDefinition<Flags> }): string {
  const rows = Object.entries(definition.flags).map(([
    name,
    flag,
  ]) => `  ${flagText({
    name,
    flag,
  })}\n    ${flag.required ? 'Required. ' : ''}${flag.description}`)

  return [
    usageOf({ definition }),
    definition.summary,
    '',
    'flags:',
    ...rows,
    '',
    `example: ${definition.example}`,
    '',
  ].join('\n')
}

function optionsOf({ flags }: { flags: Flags }): Options {
  return {
    ...COMMON,
    ...Object.fromEntries(Object.entries(flags).map(([
      name,
      flag,
    ]) => [
      name,
      { type: flag.type === 'boolean' ? 'boolean' as const : 'string' as const },
    ])),
  }
}

function missing({
  name,
  flag,
  example,
}: {
  name: string
  flag: Flag
  example: string
}): UsageError {
  return new UsageError({
    message: `missing --${name}`,
    fix: `add ${flagText({
      name,
      flag,
    })}; ${flag.description}`,
    example,
  })
}

// Declares a command once: its flags give it its types, its parsing, its errors and its help.
export function defineCommand<const F extends Flags>({
  name,
  summary,
  flags: declared,
  example,
  check,
  run,
  hints,
}: CommandDefinition<F>): Command {
  const definition = {
    name,
    summary,
    flags: declared,
    example,
    check,
    run,
    hints,
  } as unknown as CommandDefinition<Flags>
  const flags: Flags = definition.flags
  const options = optionsOf({ flags })

  async function execute({ args }: { args: string[] }): Promise<Record<string, unknown>> {
    try {
      let parsed

      try {
        parsed = parse({
          args,
          options,
          positionals: 0,
        })
      } catch (error) {
        if (error instanceof TitanError && error.code === 'VALIDATION_ERROR') {
          throw new UsageError({
            message: error.message,
            fix: `run othrys help ${definition.name} for its flags`,
          })
        }

        throw error
      }

      const input: Record<string, string | boolean> = {}

      for (const [
        name,
        flag,
      ] of Object.entries(flags)) {
        const value = parsed.values[name]

        if (value === undefined) {
          if (flag.required) {
            throw missing({
              name,
              flag,
              example: definition.example,
            })
          }

          continue
        }

        if (flag.type === 'choice' && !flag.values.includes(String(value))) {
          throw new UsageError({
            message: `--${name} ${String(value)} is not one of ${flag.values.join(', ')}`,
            fix: `use --${name} with ${flag.values.join(', ')}`,
          })
        }

        input[name] = value
      }

      definition.check?.({ input: input as Input<Flags> })
      const output = await definition.run({
        input: input as Input<Flags>,
        titanId: parsed.titanId,
      })
      const hints = definition.hints?.({
        input: input as Input<Flags>,
        output,
      }) ?? []

      return hints.length ? {
        ...output,
        help: hints,
      } : output
    } catch (error) {
      if (error instanceof UsageError && !error.example) {
        throw new UsageError({
          message: error.message,
          fix: error.fix,
          example: definition.example,
        })
      }

      throw error
    }
  }

  return {
    name: definition.name,
    summary: definition.summary,
    flags,
    example,
    usage: usageOf({ definition }),
    help: helpOf({ definition }),
    execute,
  }
}
