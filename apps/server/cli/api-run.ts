import { Writable } from 'node:stream'
import { taskTitan } from '#workers/task-runtime.ts'
import { workerIdentity } from '#workers/worker-identity.ts'
import { TitanError } from '#store/errors.ts'
import { runCli } from './run.ts'
import { cliArguments } from './arguments.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { commandTitan } from './cli-support.ts'
import { IDENTITY, requestEnv, requestErrorCode, requestExitCode, requestInvocation, runForClient } from './request-context.ts'

type RunRequest = {
  argv: string[]
  cwd: string
  env: Partial<Record<(typeof IDENTITY)[number], string>>
  stdin?: string
}

export type RunAnswer = {
  stdout: string
  exitCode: number
  stdoutHoldsError?: boolean
}

const strings = ({ value }: { value: unknown }) => Array.isArray(value) && value.every(item => typeof item === 'string')

function namedTitan({ argv }: Pick<RunRequest, 'argv'>): string {
  const flag = cliArguments({ argv }).tokens.findLast(token => token.kind === 'option' && token.name === 'titan')

  return commandTitan({ titan: flag?.kind === 'option' ? flag.value : undefined })
}

function request({ body }: { body: unknown }): RunRequest {
  const given = (body ?? {}) as Partial<Record<keyof RunRequest, unknown>>
  const env = (given.env ?? {}) as Record<string, unknown>

  if (!strings({ value: given.argv }) || typeof given.cwd !== 'string' || !given.cwd.startsWith('/')
    || (given.stdin !== undefined && typeof given.stdin !== 'string')
    || typeof env !== 'object' || Object.values(env).some(value => typeof value !== 'string')) {
    throw new TitanError({
      message: 'a run needs argv, an absolute cwd, string identity variables and optional stdin text',
      code: 'VALIDATION_ERROR',
    })
  }

  return {
    argv: given.argv as string[],
    cwd: given.cwd,
    env: Object.fromEntries(IDENTITY.flatMap(name => typeof env[name] === 'string' ? [
      [
        name,
        env[name],
      ],
    ] : [])),
    stdin: given.stdin as string | undefined,
  }
}

export async function runForRequest({
  body,
  waitForTitanRestore,
}: {
  body: unknown
  waitForTitanRestore({ titanId }: { titanId: string }): Promise<void>
}): Promise<RunAnswer> {
  const {
    argv,
    cwd,
    env,
    stdin,
  } = request({ body })
  const task = workerIdentity({ env })?.task
  const owner = task && taskTitan({ task })

  if (owner) {
    env.OTHRYS_TITAN = owner
  }

  let stdout = ''
  let stdoutHoldsError = false
  const sink = ({ error }: { error: boolean }) => new Writable({
    // eslint-disable-next-line othrys/object-params -- Node's Writable owns the write signature.
    write(
      chunk,
      _encoding,
      done,
    ) {
      stdout += String(chunk)

      if (error) {
        stdoutHoldsError = true
      }

      done()
    },
  })

  return runForClient({
    identity: env,
    cwd,
    stdin,
    run: async () => {
      const started = performance.now()
      const titanId = namedTitan({ argv })
      await runCli({
        argv,
        stdout: sink({ error: false }),
        stderr: sink({ error: true }),
        remote: true,
        beforeCommand: () => waitForTitanRestore({ titanId }),
      })
      const exitCode = requestExitCode() ?? 0

      log({
        operation: 'command.cli',
        name: requestInvocation().name,
        // An unlabelled command line is the owner's terminal, as its events record it.
        actor: requestEnv().OTHRYS_ACTOR || 'cli',
        titanId,
        taskId: env.OTHRYS_TASK,
        exitCode,
        code: requestErrorCode(),
        bytes: Buffer.byteLength(stdout),
        ms: performance.now() - started,
      })

      return {
        stdout,
        exitCode,
        stdoutHoldsError,
      }
    },
  })
}
