import { accountOut, quietTryDue } from '#accounts/account-waits.ts'
import { allowsAccount } from '#titan/limit.ts'
import type { Host } from '#workers/hosting/host-types.ts'
import type { TitanState } from '#store/model.ts'
import { pendingWakeItems } from '#titan/wake-items.ts'
import { loadTitan } from '#store/store.ts'
import { harnessAccounts, runsOwnLogin } from '#accounts/account-choice.ts'
import type { trackChildren } from '#agents/children.ts'
import { requireAccount, titanDispatch } from '#accounts/titan-dispatch.ts'
import { accountEnv, accountEnvironment } from '#accounts/dispatch.ts'
import { defaultLogin, loginFolder, type EffectiveDispatch } from '#accounts/dispatch-config.ts'
import type { AgentConfig } from '#workers/model.ts'
import { titanFastReaches, type Provider } from '#agents/provider.ts'
import { providerIdOf, type ProviderId } from '#agents/providers.ts'
import { helperAgent } from './route.ts'
import { createRoutineHelper } from './runner.ts'
import { coolingDown, pendingHelperBatches, type HelperAgent } from './state.ts'
import { accountWait } from '#accounts/quota-state.ts'
import { mayRun } from '#pauses/gate.ts'

// The routine helper as a Titan's server runs it: whether it may take work, and the agent, account and context it runs with.
export function createHostedHelper({
  titanId,
  providers,
  children,
  helperBound,
  keepHelperOff,
  changed,
  environment,
  digest,
  armWake,
  host,
}: {
  titanId: string
  providers: Record<ProviderId, Provider>
  children: ReturnType<typeof trackChildren>
  helperBound?: number
  keepHelperOff?: boolean
  changed(): void
  environment({ titan }: { titan?: boolean }): NodeJS.ProcessEnv
  digest({
    onlyTasks,
    previousDigest,
    checkpointed,
  }: {
    onlyTasks?: string[]
    previousDigest?: string
    checkpointed?: boolean
  }): Promise<string>
  armWake(): void
  host(): Host
}) {
  const hasPendingHandbacks = ({ state }: { state: TitanState }) =>
    pendingHelperBatches({ state }).length > 0

  const helperPending = () => {
    const state = loadTitan({ titanId }).state

    return pendingWakeItems({state}).some(note=>note.helper && !note.shown && mayRun({
      state,
      card:state.cards[note.task??''],
      account:null,
    })) || hasPendingHandbacks({ state })
  }

  const accountKept = ({
    candidate,
    effective,
  }: {
    candidate: AgentConfig
    effective: EffectiveDispatch
  }) => {
    const names = harnessAccounts({
      effective,
      harness: candidate.harness,
    })

    if (candidate.account !== undefined) {
      const registered = effective.accounts[candidate.account]?.provider === candidate.harness

      return registered && allowsAccount({
        limit: effective.limit,
        account: candidate.account,
      })
    }

    return names.length > 0 || runsOwnLogin({
      effective,
      harness: candidate.harness,
    })
  }

  const usableHelper = ({
    state,
    effective,
    running,
  }: {
    state: TitanState
    effective: EffectiveDispatch
    running?: HelperAgent
  }) => {
    const candidate = helperAgent({
      state,
      effective,
      running,
      keepOff: keepHelperOff,
    })

    return candidate && accountKept({
      candidate,
      effective,
    }) ? candidate : undefined
  }

  const helperOpen = ({ state }: { state: TitanState }) => {
    const effective = titanDispatch({ state })
    const candidate = usableHelper({
      state,
      effective,
    })

    if (!candidate) {
      return false
    }

    const { name } = requireAccount({
      effective,
      harness: candidate.harness,
      prefer: candidate.account,
    })
    const needsMain = pendingHelperBatches({ state }).some(batch => {
      const account = batch.agent?.account

      return !account || !accountWait({
        waits: state.accountWaits,
        account,
        model: batch.agent?.model,
      })
    })

    const mayTry = name === undefined || quietTryDue({ account: name }) || !accountOut({
      account: name,
      model: candidate.model,
    })

    return !needsMain && mayTry && mayRun({
      state,
      account: null,
    }) && !coolingDown({
      state,
      now: Date.now(),
    })
  }

  const helper = createRoutineHelper({
    titanId,
    spawned: children.spawned,
    provider: ({ harness }) => providers[providerIdOf({ harness })],
    environment: ({
      harness,
      actor,
      account: selectedAccount,
      loginFolder: selectedFolder,
    }) => {
      const env = {
        ...environment({ titan: true }),
        OTHRYS_ACTOR: actor,
        OTHRYS_HELPER: actor,
      }

      if (selectedFolder) {
        return accountEnvironment({
          account: {
            provider: harness,
            folder: selectedFolder,
          },
          env,
        })
      }

      const { account } = requireAccount({
        effective: titanDispatch({ state: loadTitan({ titanId }).state }),
        harness,
        prefer: selectedAccount,
      })

      return accountEnv({
        account,
        env,
      })
    },
    context: ({
      tasks,
      previousDigest,
    }) => digest({
      onlyTasks: tasks,
      previousDigest,
      checkpointed: true,
    }),
    changed: () => {
      changed()
      armWake()
    },
    bound: helperBound,
    agentFor: async ({ running }) => {
      const state = loadTitan({ titanId }).state
      const effective = titanDispatch({ state })
      const candidate = usableHelper({
        state,
        effective,
        running,
      })

      if (!candidate) {
        return undefined
      }

      const {
        name,
        account,
      } = requireAccount({
        effective,
        harness: candidate.harness,
        prefer: candidate.account,
      })

      const nativeDefault = defaultLogin({ provider: candidate.harness })
      const folder = account ? loginFolder({ account }) : nativeDefault
      const titanFast = await titanFastReaches({
        titanFast: state.config?.titan.agent?.fast,
        models: () => host().models({
          harness: candidate.harness,
          account: name,
        }),
        model: candidate.model,
      })
      const agent: HelperAgent = {
        ...candidate,
        account: name,
        loginFolder: folder,
      }

      if (candidate.fast || titanFast) {
        agent.fast = true
      }

      return agent
    },
    outcomesReady: armWake,
  })

  return {
    helper,
    helperPending,
    helperOpen,
  }
}
