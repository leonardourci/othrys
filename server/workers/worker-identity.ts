import { ownerActor } from '#core/actors.ts'
import { requestEnv } from '#core/request-context.ts'
import { TitanError } from '#store/errors.ts'
import { canonical, othrysHome } from '#store/paths.ts'
import { TITAN_CARD } from '#titan/identity.ts'

const WORKER_PREFIX = 'worker:'

export type WorkerIdentity = {
  // Missing when the environment names a worker but not its task.
  task?: string
}

const taskOf = ({ actor }: { actor?: string }) =>
  actor?.startsWith(WORKER_PREFIX) ? actor.slice(WORKER_PREFIX.length) || undefined : undefined

// Whether a command line comes from a worker, and from which task. It reads every variable Othrys sets for a worker
// and the --actor of one Othrys does not run. It guards against a worker's mistakes; one that rewrites its own
// environment is not stopped.
export function workerIdentity({
  actor,
  env = requestEnv(),
}: {
  actor?: string
  env?: NodeJS.ProcessEnv
} = {}): WorkerIdentity | undefined {
  const started = env.OTHRYS_TASK && env.OTHRYS_TASK !== TITAN_CARD ? env.OTHRYS_TASK : undefined
  const task = taskOf({ actor: env.OTHRYS_ACTOR }) ?? started ?? taskOf({ actor })
  const claimed = [
    env.OTHRYS_ACTOR,
    actor,
  ].some(name => name?.startsWith(WORKER_PREFIX))

  if (claimed || task !== undefined || env.OTHRYS_STEERING_WORKER) {
    return { task }
  }

  return undefined
}

// The actor a command records when none is declared: the worker's own, or the owner's terminal.
export function defaultActor(): string {
  const env = requestEnv()

  if (env.OTHRYS_ACTOR) {
    return env.OTHRYS_ACTOR
  }

  const identity = workerIdentity()

  return identity?.task ? `${WORKER_PREFIX}${identity.task}` : 'cli'
}

// Whether an agent works in the home that started it, not in a scratch home of its own.
export function inOwnHome(): boolean {
  const home = requestEnv().OTHRYS_WORKER_HOME

  // A symlinked home and its target are one home.
  return home === undefined || canonical({ path: home }) === canonical({ path: othrysHome() })
}

// An agent Othrys runs acts only under its own name, so --actor cannot lend it what only the owner or Titan may do.
export function requireOwnActor({ declared }: { declared: string[] }): void {
  const own = defaultActor()
  const other = declared.find(actor => actor !== own)

  if (other === undefined || ownerActor({ actor: own }) || !inOwnHome()) {
    return
  }

  throw new TitanError({
    message: `${own} cannot act as ${other}`,
    code: 'FORBIDDEN',
    help: ['Leave out --actor; Othrys records the change under your own name'],
  })
}
