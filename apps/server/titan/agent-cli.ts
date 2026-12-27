import { candidates, effectiveDispatch } from '#accounts/dispatch-config.ts'
import { WRITE, meta, parse, required, type Options, type Output } from '#cli/cli-support.ts'
import type { Meta } from '#cli/command-meta.ts'
import { agentRequest } from '#cli/request-context.ts'
import { TitanError } from '#store/errors.ts'
import type { TitanState } from '#store/model.ts'
import { loadTitan } from '#store/store.ts'
import type { OwnerAsk } from '#tasks/model.ts'
import { ownerAsk } from '#tasks/owner-ask.ts'
import { untilTime } from '#tasks/worker-wait.ts'
import { workerIdentity } from '#workers/worker-identity.ts'
import { localAgentName, ownerActor } from './actors.ts'
import { chooseTitanAgent, endLoanNow, presentAgent } from './agent-loan.ts'
import type { TitanAgentLoan } from './model.ts'

const CHOICE_FLAGS = [
  'harness',
  'account',
  'model',
  'effort',
] as const

const AGENT_OPTIONS: Options = {
  ...WRITE,
  harness: { type: 'string' },
  account: { type: 'string' },
  model: { type: 'string' },
  effort: { type: 'string' },
  until: { type: 'string' },
  back: { type: 'boolean' },
  ask: { type: 'string' },
  message: { type: 'string' },
}

type Values = ReturnType<typeof parse>['values']

const refuse = ({
  message,
  help,
}: {
  message: string
  help?: string[]
}) => new TitanError({
  message,
  code: 'VALIDATION_ERROR',
  help,
})

function shownAgent({ titanId }: { titanId: string }): Output {
  const { state } = loadTitan({ titanId })
  const loan = state.config?.titan.loan

  return {
    agent: presentAgent({ state }),
    ...(loan ? {
      until: loan.until,
      earlier: loan.earlier,
      ask: loan.ask,
    } : {}),
  }
}

function untilOf({
  values,
  at,
}: {
  values: Values
  at: string
}): string | undefined {
  if (values.until === undefined) {
    return undefined
  }

  const time = untilTime({
    until: String(values.until),
    declaredAt: Date.parse(at),
  })

  if (time === undefined || time <= Date.parse(at)) {
    throw refuse({
      message: `--until "${values.until}" is not a time to come`,
      help: ['Give an ISO time with its zone, such as 2026-12-17T14:00:00-03:00, or a number of minutes'],
    })
  }

  return new Date(time).toISOString()
}

function permission({
  state,
  values,
  change,
}: {
  state: TitanState
  values: Values
  change: Meta
}): OwnerAsk | undefined {
  const { actor } = change
  const namesAgent = localAgentName({ actor }) !== undefined
  const fromAgent = agentRequest() || namesAgent || !ownerActor({ actor })

  if (!fromAgent) {
    return undefined
  }

  if (!values.ask || !values.message) {
    throw refuse({
      message: 'Titan changes its agent only on the owner’s word: pass their exact words with --ask and the ID of that message with --message',
    })
  }

  const ask = ownerAsk({
    state,
    text: String(values.ask),
    message: String(values.message),
    actor,
    at: change.at,
  })

  if (localAgentName({ actor: ask.actor }) !== undefined) {
    throw refuse({ message: 'That message came from an agent, not from the owner' })
  }

  return ask
}

export async function titanAgentAction({ args }: { args: string[] }): Promise<Output> {
  const {
    values,
    titanId,
  } = parse({
    args,
    options: AGENT_OPTIONS,
    positionals: 1,
  })
  const choice = Object.fromEntries(CHOICE_FLAGS.flatMap(flag => values[flag] === undefined ? [] : [
    [
      flag,
      required({
        value: String(values[flag]).trim(),
        what: `--${flag}`,
      }),
    ],
  ]))
  const chooses = Object.keys(choice).length > 0

  if (!chooses && !values.back) {
    if (values.until !== undefined) {
      throw refuse({ message: '--until needs the agent to run on until then: --harness, --account, --model or --effort' })
    }

    return shownAgent({ titanId })
  }

  if (chooses && values.back) {
    throw refuse({ message: '--back returns to the earlier agent and takes no other choice' })
  }

  const change = meta({ values })

  if (workerIdentity({ actor: change.actor })) {
    throw refuse({ message: 'Only Titan or the owner changes the agent Titan runs on' })
  }

  const { state } = loadTitan({ titanId })
  const alreadySaved = change.id !== undefined && Object.hasOwn(
    state.eventIds,
    change.id,
  )

  if (alreadySaved) {
    return shownAgent({ titanId })
  }

  if (values.back) {
    if (!await endLoanNow({
      titanId,
      meta: change,
    })) {
      throw refuse({ message: 'Titan already runs on its own agent' })
    }

    return shownAgent({ titanId })
  }

  const until = untilOf({
    values,
    at: change.at,
  })
  const ask = permission({
    state,
    values,
    change,
  })
  const present = presentAgent({ state })
  const accountHarness = choice.account && effectiveDispatch().accounts[choice.account]?.provider
  const harness = choice.harness ?? accountHarness ?? present.harness
  const chosen = candidates({
    value: [
      {
        ...(harness === present.harness ? present : {}),
        harness,
        ...choice,
      },
    ],
  })[0]!
  const loan: Pick<TitanAgentLoan, 'until' | 'ask'> = {}

  if (until) {
    loan.until = until
  }

  if (ask) {
    loan.ask = ask
  }

  await chooseTitanAgent({
    titanId,
    chosen,
    meta: change,
    loan: until || ask ? loan : undefined,
  })

  return {
    ...shownAgent({ titanId }),
    help: ['It starts with Titan’s next turn; the running turn stays where it is'],
  }
}
