import { AsyncLocalStorage } from 'node:async_hooks'
import { OWNER_ACTORS, TITAN_ACTOR } from '#titan/actors.ts'
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

// Who asked and from where, for a command the server runs for a client; a CLI run outside the server uses its own process.
type Request = {
  env: NodeJS.ProcessEnv
  cwd: string
  stdin?: string
  invocation: {
    name?: string
    plain?: boolean
  }
  exitCode?: number
  errorCode?: string
}

const current = new AsyncLocalStorage<Request>()
const ownProcess: Pick<Request, 'invocation'> = { invocation: {} }

export const requestInvocation = (): Request['invocation'] => (current.getStore() ?? ownProcess).invocation

// What the formatted error asked the exit code to be, for a command run for a client.
export const recordExitCode = ({ code }: { code: number }) => {
  const request = current.getStore()

  if (request) {
    request.exitCode = code
  } else {
    process.exitCode = code
  }
}

export const recordErrorCode = ({ code }: { code: string }) => {
  const request = current.getStore()

  if (request) {
    request.errorCode = code
  }
}

export const requestErrorCode = () => current.getStore()?.errorCode

export const requestExitCode = () => current.getStore()?.exitCode

// The variables a client sends with each command: who it is, and the terminal or task it runs in.
export const IDENTITY = [
  'OTHRYS_ACTOR',
  'OTHRYS_HELPER',
  'OTHRYS_TASK',
  'OTHRYS_TITAN',
  'OTHRYS_STEERING_WORKER',
  'OTHRYS_WORKER_HOME',
  'OTHRYS_HOSTED',
  'TMUX_PANE',
  'HERDR_PANE_ID',
] as const

export const requestEnv = (): NodeJS.ProcessEnv => current.getStore()?.env ?? process.env

export const titanActor = ({ actor }: { actor?: string }) =>
  actor === TITAN_ACTOR || requestEnv().OTHRYS_ACTOR === TITAN_ACTOR

const isAgent = ({ env }: { env: NodeJS.ProcessEnv }) => {
  const actor = env.OTHRYS_ACTOR ?? ''

  return actor === TITAN_ACTOR || actor.startsWith('worker:') || actor.startsWith('helper:') || Boolean(env.OTHRYS_TASK)
}

// A helper sometimes makes up its own name; OTHRYS_HELPER holds the one its grant and lease use.
// KEEP: An agent that signs as the owner is still that agent, since the owner's words allow what an agent's do not.
export function trueActor({
  actor,
  env = requestEnv(),
}: {
  actor?: string
  env?: NodeJS.ProcessEnv
}): string | undefined {
  if (env.OTHRYS_HELPER && actor?.startsWith('helper:')) {
    return env.OTHRYS_HELPER
  }

  const signsAsOwner = OWNER_ACTORS.includes(actor ?? '')

  if (!signsAsOwner || !isAgent({ env })) {
    return actor
  }

  const named = env.OTHRYS_ACTOR !== undefined && !OWNER_ACTORS.includes(env.OTHRYS_ACTOR)

  return named ? env.OTHRYS_ACTOR : `worker:${env.OTHRYS_TASK}`
}

export const requestCwd = (): string => current.getStore()?.cwd ?? process.cwd()

export function runForClient<T>({
  identity,
  cwd,
  stdin,
  run,
}: {
  identity: Partial<Record<(typeof IDENTITY)[number], string>>
  cwd: string
  stdin?: string
  run(): T
}): T {
  const env: NodeJS.ProcessEnv = { ...process.env }

  for (const name of IDENTITY) {
    delete env[name]

    if (typeof identity[name] === 'string') {
      env[name] = identity[name]
    }
  }

  if (env.OTHRYS_ACTOR !== undefined) {
    env.OTHRYS_ACTOR = trueActor({
      actor: env.OTHRYS_ACTOR,
      env,
    })
  }

  return current.run(
    {
      env,
      cwd,
      stdin,
      invocation: {},
    },
    run,
  )
}

// A command's --file: `-` is the client's stdin, and a relative path is the client's.
export function readInput({ file }: { file: string }): string {
  if (file === '-') {
    const request = current.getStore()

    return request ? request.stdin ?? '' : readFileSync(
      0,
      'utf8',
    )
  }

  return readFileSync(
    isAbsolute(file) ? file : join(
      requestCwd(),
      file,
    ),
    'utf8',
  )
}

export const agentRequest = (): boolean => isAgent({ env: requestEnv() })
