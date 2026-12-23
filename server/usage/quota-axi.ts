import { runProcess } from '#core/run-process.ts'
import { loginVariable, type Account } from '#workers/dispatch-config.ts'
import { accountEnvironment } from '#workers/dispatch.ts'
import type { AccountReading, EffectiveQuota, ModelQuota, QuotaState, ReadAccount } from './reading.ts'

const QUOTA_RUN_MS = 15_000

interface ProviderQuota {
  provider: string
  plan?: string
  notSetUp?: boolean
  state?: QuotaState
  quotaSemantics?: { effectiveAvailability?: (EffectiveQuota & { scope?: string })[] }
  windows?: {
    label?: string
    percentRemaining?: number
    percentUsed?: number
    resetsAt?: string
  }[]
}

const unusable = ({ state }: { state?: QuotaState }) =>
  state?.authStatus === 'unusable' || (!state?.authStatus && state?.status === 'auth_required')

function quotaArgs({
  account,
  env,
  command,
}: {
  account: Account
  env: NodeJS.ProcessEnv
  command?: string
}): string[] {
  const named = Boolean(env[loginVariable({ provider: account.provider })])
  const profileOnly = !command && named && !env.QUOTA_AXI_SNAPSHOT

  return [
    ...(command ? [command] : []),
    '--provider',
    account.provider,
    ...(profileOnly ? ['--profile-only'] : []),
    '--no-credential-refresh',
    '--max-age',
    '0',
    '--full',
    '--json',
  ]
}

function parsed({ stdout }: { stdout: string }): unknown {
  try {
    return JSON.parse(stdout)
  } catch {
    return undefined
  }
}

export const readQuotaAxi: ReadAccount = async ({ account }) => {
  const readAt = Date.now()
  const env = accountEnvironment({ account })
  const result = await runProcess({
    command: 'quota-axi',
    args: quotaArgs({
      account,
      env,
    }),
    env,
    timeout: QUOTA_RUN_MS,
  })
  const report = parsed({ stdout: result.stdout }) as { providers?: ProviderQuota[] } | undefined
  const rows = Array.isArray(report?.providers) ? report.providers : []
  const row = rows.find(p => p?.provider === account.provider)

  if (!row) {
    return {
      auth: 'unknown',
      windows: [],
      readAt,
      failed: true,
    }
  }

  const state = row.state
  let auth: AccountReading['auth'] = 'unknown'

  if (row.notSetUp || unusable({ state })) {
    auth = 'signed-out'
  } else if (state?.authStatus === 'usable' || state?.authStatus === 'expired_refreshable'
    || (!state?.authStatus && state?.status === 'fresh')) {
    // quota-axi 5 leaves authStatus out when it read the account fresh.
    auth = 'usable'
  }

  return {
    auth,
    readAt,
    ...(row.plan ? { plan: row.plan } : {}),
    windows: (row.windows ?? []).flatMap(window => {
      const used = window.percentUsed
        ?? (window.percentRemaining === undefined ? undefined : 100 - window.percentRemaining)

      return window.label && used !== undefined ? [
        {
          label: window.label,
          used,
          ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
        },
      ] : []
    }),
    ...(!state?.stale ? { effective: row.quotaSemantics?.effectiveAvailability?.find(scope => scope.scope === 'all_models') } : {}),
  }
}

export async function readQuotaAxiModels({ account }: { account: Account }): Promise<{
  models: ModelQuota[]
  signedOut: boolean
} | undefined> {
  const env = accountEnvironment({ account })
  const result = await runProcess({
    command: 'quota-axi',
    args: quotaArgs({
      account,
      env,
      command: 'models',
    }),
    env,
    timeout: QUOTA_RUN_MS,
  })
  const report = parsed({ stdout: result.stdout }) as { models?: ModelQuota[] } | undefined

  if (!Array.isArray(report?.models)) {
    return undefined
  }

  const models = report.models.filter(row => row?.provider === account.provider)

  return {
    models,
    signedOut: models.some(row => unusable({ state: row.state })),
  }
}
