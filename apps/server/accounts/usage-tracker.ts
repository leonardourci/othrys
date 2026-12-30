import { isDeepStrictEqual } from 'node:util'
import { harnessAccount } from './account-choice.ts'
import { readUsage } from './dispatch.ts'
import { recordQuotaWarnings } from './quota-warning.ts'
import { defaultLogin, effectiveDispatch } from './dispatch-config.ts'
import type { AgentRef } from '#workers/model.ts'
import { mergeWindows, type HostedUsage, type UsageReading } from '#agents/provider.ts'
import { harnessOf } from '#agents/providers.ts'
import { sessionId } from '#workers/session-attachments.ts'
import { usageFor } from './usage.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import { fullModelName } from './model-catalog.ts'
import { findCard } from '#tasks/push-rules.ts'
import { loadTitan } from '#store/store.ts'
import type { Host } from '#workers/hosting/host-types.ts'

const plans = new Map<string, Awaited<ReturnType<typeof readUsage>>>()
const planReads = new Map<string, number>()
let nextPlanRead = 0
// Each Titan's usage views, rebuilt when a login's plan limits change.
const trackers = new Set<() => void>()

// What each hosted session and login reported about its usage, and the usage views built from it.
export function createUsageTracker({
  titanId,
  streamed,
  usageChanged,
  usages = new Map<string, Omit<HostedUsage, 'type'>>(),
}: {
  titanId: string
  streamed({ session }: { session: string }): void
  // Rebuilds and pushes the usage of every session in the Titan, once for all of them.
  usageChanged(): void
  usages?: Map<string, Omit<HostedUsage, 'type'>>
}) {
  const usageAccount = ({
    agent,
    effective = effectiveDispatch(),
  }: {
    agent: AgentRef
    effective?: ReturnType<typeof effectiveDispatch>
  }) => {
    const harness = harnessOf({ provider: agent.provider })
    const name = agent.account ?? harnessAccount({
      effective,
      harness,
    })
    const account = name ? effective.accounts[name] : undefined
    const configuredFolder = account?.provider === harness ? account.folder : undefined
    const folder = agent.loginFolder ?? configuredFolder ?? defaultLogin({ provider: harness })

    return {
      name,
      folder,
      harness,
      key: `${harness}:${folder}`,
    }
  }

  trackers.add(usageChanged)

  const mergeUsage = ({
    key,
    activity,
  }: {
    key: string
    activity: HostedUsage
  }): UsageReading => {
    const before = usages.get(key) ?? {}
    const reading: Omit<HostedUsage, 'type'> = {
      ...before,
      ...Object.fromEntries(([
        'used',
        'window',
        'cost',
        'inputTokens',
        'plan',
      ] as const).flatMap(field => activity[field] === undefined ? [] : [
        [
          field,
          activity[field],
        ],
      ])),
    }

    if (activity.limits) {
      reading.limits = mergeWindows({
        base: before.limits ?? [],
        over: activity.limits,
      })
    }

    usages.set(
      key,
      reading,
    )

    streamed?.({ session: key })

    return reading
  }

  const usageViews: Host['usageViews'] = ({
    spend = {},
    readings = {},
  }) => {
    const state = loadTitan({ titanId }).state
    const effective = effectiveDispatch()

    return Object.fromEntries(Object.values(state.cards).flatMap(card => {
      const agent = card.agent

      if (!agent) {
        return []
      }

      const key = sessionId({ agent })
      const account = usageAccount({
        agent,
        effective,
      })

      return [
        [
          card.id,
          usageFor({
            agent: card.agent,
            model: card.settings?.model && fullModelName({ model: card.settings.model }),
            live: usages.get(key),
            transcript: readings[key],
            plan: plans.get(account.key),
            account: account.name,
            spend: spend[card.id],
            helper: card.id === TITAN_CARD ? state.helper?.usage : undefined,
          }),
        ],
      ]
    }))
  }

  const usage: Host['usage'] = async ({
    card: ref,
    spend = {},
    readings = {},
  } = {}) => {
    const state = loadTitan({ titanId }).state
    const card = ref ? findCard({
      state,
      ref,
    }) : state.cards[TITAN_CARD]
    const agent = card?.agent

    if (!agent) {
      return { usage: ref ? 'none: task has no agent session' : 'none: Titan has not started a session' }
    }

    const key = sessionId({ agent })
    const account = usageAccount({ agent })

    return usageFor({
      agent,
      account: account.name,
      model: card.settings?.model && fullModelName({ model: card.settings.model }),
      live: usages.get(key),
      transcript: readings[key],
      plan: plans.get(account.key),
      spend: spend[card.id],
      helper: card.id === TITAN_CARD ? state.helper?.usage : undefined,
    })
  }

  const refreshUsage: Host['refreshUsage'] = async ({
    card: ref,
    force = false,
  }) => {
    const state = loadTitan({ titanId }).state
    const card = ref ? findCard({
      state,
      ref,
    }) : state.cards[TITAN_CARD]

    if (!card?.agent) {
      return { refreshed: 'none: no agent session' }
    }

    const account = usageAccount({ agent: card.agent })
    const generation = ++nextPlanRead
    planReads.set(
      account.key,
      generation,
    )
    const plan = await readUsage({
      refresh: force,
      account: {
        provider: account.harness,
        folder: account.folder,
      },
    })

    if (planReads.get(account.key) !== generation) {
      return { refreshed: 'cached plan limits' }
    }

    await recordQuotaWarnings({
      titanId,
      account: account.name,
      limits: plan?.windows,
    })

    const changed = !plans.has(account.key) || !isDeepStrictEqual(
      plans.get(account.key),
      plan,
    )

    if (changed) {
      plans.set(
        account.key,
        plan,
      )

      for (const notify of trackers) {
        notify()
      }

      return { refreshed: 'plan limits' }
    }

    return { refreshed: 'cached plan limits' }
  }

  return {
    close() {
      trackers.delete(usageChanged)

      if (trackers.size === 0) {
        plans.clear()
        planReads.clear()
      }
    },
    mergeUsage,
    usageViews,
    usage,
    refreshUsage,
  }
}
